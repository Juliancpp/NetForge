import { useMemo, useState } from "react";
import {
  Download,
  Monitor,
  TableProperties,
  Terminal,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Drawer,
  Empty,
  PageHeading,
  SearchBox,
  Section,
} from "@/components/shared/ui";
import { downloadData, useNetwork } from "@/services/network";
import { serverAdmin } from "@/services/server-admin";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The operation failed.";
}

function detail(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "—";
}

export function ServerAgents() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [vlan, setVlan] = useState("all");
  const [status, setStatus] = useState("all");
  const agents = data.agents.filter(
    (agent) =>
      `${agent.id} ${agent.mac} ${agent.sessionId ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (vlan === "all" || String(agent.vlan) === vlan) &&
      (status === "all" || agent.status === status),
  );
  return (
    <>
      <PageHeading
        title="Connected Agents"
        description="Real Server registry entries. Learned MAC entries are tracked separately."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-agents.json", agents)}
          >
            <Download />
            Export
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search node, MAC, or session…"
        />
        <select
          aria-label="Filter agents by VLAN"
          value={vlan}
          onChange={(event) => setVlan(event.target.value)}
        >
          <option value="all">All VLANs</option>
          {data.vlans.map((item) => (
            <option key={item.id} value={item.id}>
              VLAN {item.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter agents by status"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="online">online</option>
          <option value="offline">offline</option>
        </select>
      </div>
      <Section title="Server node registry" icon={<Monitor />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>NODE ID</th>
                <th>CLIENT</th>
                <th>VIRTUAL MAC</th>
                <th>VLAN</th>
                <th>SESSION UUID</th>
                <th>STATUS</th>
                <th>CONNECTED</th>
                <th>LAST HEARTBEAT</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr
                  key={agent.sessionId ?? agent.id}
                  data-testid={`agent-${agent.id}`}
                >
                  <td>{agent.id}</td>
                  <td>{agent.clientType ?? "unknown"}</td>
                  <td className="mono">{agent.mac}</td>
                  <td>
                    <Badge tone={agent.vlan === 20 ? "violet" : "cyan"}>
                      {agent.vlan}
                    </Badge>
                  </td>
                  <td className="mono">{agent.sessionId ?? "Unavailable"}</td>
                  <td>
                    <Badge
                      tone={agent.status === "online" ? "success" : "muted"}
                    >
                      {agent.status}
                    </Badge>
                  </td>
                  <td className="mono">
                    t+{agent.connectedMonotonic?.toFixed(3) ?? "—"}s
                  </td>
                  <td className="mono">
                    t+{agent.lastHeartbeatMonotonic?.toFixed(3) ?? "—"}s
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!agents.length && (
          <Empty>No registry entries match these filters.</Empty>
        )}
      </Section>
    </>
  );
}

export function ServerMacTable() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clock = Math.max(
    0,
    ...data.agents.map((agent) => agent.lastHeartbeatMonotonic ?? 0),
    ...data.macTable.map((entry) => entry.lastSeenMonotonic ?? 0),
  );
  const entries = data.macTable.filter((entry) =>
    `${entry.mac} ${entry.agent} ${entry.sessionId ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  async function clear() {
    setBusy(true);
    setError(null);
    try {
      await serverAdmin.clearMacTable();
      setConfirm(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeading
        title="MAC Address Table"
        description="Real forwarding entries learned by the Server. Clearing them does not disconnect Agents."
        action={
          <Button
            data-testid="clear-mac"
            variant="outline"
            size="sm"
            onClick={() => setConfirm(true)}
            disabled={busy || !data.macTable.length}
          >
            <Trash2 />
            Clear MAC table
          </Button>
        }
      />
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search MAC, node, or session…"
        />
        <Badge tone="cyan">{data.macTable.length} learned</Badge>
      </div>
      <Section title="Forwarding database" icon={<TableProperties />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>MAC</th>
                <th>VLAN</th>
                <th>LOGICAL PORT</th>
                <th>NODE ID</th>
                <th>SESSION UUID</th>
                <th>LAST SEEN</th>
                <th>OBSERVED AGE</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={`${entry.vlan}-${entry.mac}`}>
                  <td className="mono text-primary">{entry.mac}</td>
                  <td>{entry.vlan}</td>
                  <td className="mono">{entry.portId ?? "Unavailable"}</td>
                  <td>{entry.agent}</td>
                  <td className="mono">{entry.sessionId ?? "Unavailable"}</td>
                  <td className="mono">{entry.lastSeen}</td>
                  <td className="mono">
                    {entry.lastSeenMonotonic === undefined
                      ? "Unavailable"
                      : `${Math.max(0, clock - entry.lastSeenMonotonic).toFixed(1)} s`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!entries.length && (
          <Empty>
            No learned MAC entries. This does not mean no Agents are connected.
          </Empty>
        )}
      </Section>
      {confirm && (
        <Drawer
          title="Clear learned MAC entries?"
          onClose={() => setConfirm(false)}
        >
          <p className="my-6 text-sm text-muted-foreground">
            The authenticated Server operation removes forwarding entries only.
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-3">
            <Button
              data-testid="confirm-clear-mac"
              variant="destructive"
              disabled={busy}
              onClick={() => void clear()}
            >
              {busy ? "Clearing…" : "Clear entries"}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        </Drawer>
      )}
    </>
  );
}

export function ServerTraffic() {
  const data = useNetwork();
  const [eventType, setEventType] = useState("all");
  const [vlan, setVlan] = useState("all");
  const [agent, setAgent] = useState("all");
  const [frameType, setFrameType] = useState("all");
  const [sequence, setSequence] = useState("");
  const events = data.serverEvents.filter((event) => {
    const eventVlan = detail(event.details["vlan_id"]);
    const eventFrame = detail(event.details["frame_type"]);
    const eventSequence = detail(event.details["sequence_number"]);
    return (
      (eventType === "all" || event.category === eventType) &&
      (vlan === "all" || eventVlan === vlan) &&
      (agent === "all" ||
        event.source === agent ||
        detail(event.details["destination_node_id"]) === agent) &&
      (frameType === "all" || eventFrame === frameType) &&
      (!sequence || eventSequence === sequence)
    );
  });
  return (
    <>
      <PageHeading
        title="Traffic Monitor"
        description="Bounded Server event observations. Forwarding is not proof of remote application delivery."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-server-events.json", events)}
          >
            <Download />
            Export
          </Button>
        }
      />
      <div className="toolbar">
        <select
          aria-label="Filter by event type"
          value={eventType}
          onChange={(event) => setEventType(event.target.value)}
        >
          <option value="all">All event types</option>
          {[...new Set(data.serverEvents.map((event) => event.category))].map(
            (category) => (
              <option key={category}>{category}</option>
            ),
          )}
        </select>
        <select
          aria-label="Filter traffic by VLAN"
          value={vlan}
          onChange={(event) => setVlan(event.target.value)}
        >
          <option value="all">All VLANs</option>
          {data.vlans.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter traffic by agent"
          value={agent}
          onChange={(event) => setAgent(event.target.value)}
        >
          <option value="all">All Agents</option>
          {data.agents.map((item) => (
            <option key={item.id}>{item.id}</option>
          ))}
        </select>
        <select
          aria-label="Filter traffic by frame type"
          value={frameType}
          onChange={(event) => setFrameType(event.target.value)}
        >
          <option value="all">All frame types</option>
          {["DATA", "ACK", "FILE_START", "FILE_CHUNK", "FILE_END"].map(
            (item) => (
              <option key={item}>{item}</option>
            ),
          )}
        </select>
        <input
          className="mono"
          aria-label="Filter by sequence number"
          placeholder="Sequence"
          value={sequence}
          onChange={(event) => setSequence(event.target.value)}
        />
      </div>
      <Section title={`${events.length} Server events`}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>TIME</th>
                <th>EVENT</th>
                <th>NODE</th>
                <th>SOURCE MAC</th>
                <th>DESTINATION MAC</th>
                <th>VLAN</th>
                <th>SEQ</th>
                <th>FRAME</th>
                <th>DECISION / DROP</th>
                <th>RULE</th>
                <th>SESSION</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id}>
                  <td className="mono">{event.timestamp}</td>
                  <td>{event.category}</td>
                  <td>{event.source}</td>
                  <td className="mono">
                    {detail(event.details["source_mac"])}
                  </td>
                  <td className="mono">
                    {detail(event.details["destination_mac"])}
                  </td>
                  <td>{detail(event.details["vlan_id"])}</td>
                  <td>{detail(event.details["sequence_number"])}</td>
                  <td>{detail(event.details["frame_type"])}</td>
                  <td>
                    {detail(
                      event.details["decision"] ?? event.details["reason"],
                    )}
                  </td>
                  <td className="mono">{detail(event.details["rule_id"])}</td>
                  <td className="mono">
                    {detail(event.details["origin_session_id"])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!events.length && (
          <Empty>No real Server events match these filters.</Empty>
        )}
      </Section>
    </>
  );
}

export function ServerLogs() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const events = useMemo(
    () =>
      data.serverEvents.filter(
        (event) =>
          (category === "all" || event.category === category) &&
          `${event.category} ${event.message} ${event.source}`
            .toLowerCase()
            .includes(query.toLowerCase()),
      ),
    [category, data.serverEvents, query],
  );
  return (
    <>
      <PageHeading
        title="Server Event Logs"
        description="Structured events retained in the Server's bounded in-memory history."
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search Server events…"
        />
        <select
          aria-label="Log category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="all">All categories</option>
          {[...new Set(data.serverEvents.map((event) => event.category))].map(
            (item) => (
              <option key={item}>{item}</option>
            ),
          )}
        </select>
      </div>
      <Section
        title="Server event console"
        icon={<Terminal />}
        action={
          <span className="section-note">{events.length} real events</span>
        }
      >
        {events.map((event) => (
          <details key={event.id} className="border-b border-border px-4 py-3">
            <summary className="cursor-pointer text-xs">
              <span className="mono mr-3 text-muted-foreground">
                {event.timestamp}
              </span>
              <Badge
                tone={
                  event.severity === "error"
                    ? "error"
                    : event.severity === "warning"
                      ? "warning"
                      : "cyan"
                }
              >
                {event.category}
              </Badge>
              <span className="ml-3">{event.message}</span>
            </summary>
            <pre className="hex-view mt-3">
              {JSON.stringify(event.details, null, 2)}
            </pre>
          </details>
        ))}
        {!events.length && <Empty>No real events match these filters.</Empty>}
      </Section>
    </>
  );
}
