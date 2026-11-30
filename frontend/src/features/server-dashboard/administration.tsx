import { useState } from "react";
import {
  Cable,
  KeyRound,
  Layers,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Empty,
  Notice,
  PageHeading,
  Section,
} from "@/components/shared/ui";
import { useNetwork } from "@/services/network";
import { serverAdmin, useAdminToken } from "@/services/server-admin";

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The Server rejected the operation.";
}

function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await operation();
      return true;
    } catch (caught) {
      setError(message(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

export function VlanManager() {
  const data = useNetwork();
  const [nodeId, setNodeId] = useState(data.agents[0]?.id ?? "");
  const [vlanId, setVlanId] = useState(String(data.vlans[0]?.id ?? 10));
  const mutation = useMutation();
  async function assign() {
    const node = data.agents.find((item) => item.id === nodeId);
    if (!node) {
      mutation.setError("Select a connected Agent.");
      return;
    }
    if (
      !window.confirm(
        `Move ${nodeId} from VLAN ${node.vlan} to VLAN ${vlanId}? Pending transmissions may be interrupted.`,
      )
    )
      return;
    await mutation.run(() => serverAdmin.assignVlan(nodeId, Number(vlanId)));
  }
  return (
    <>
      <PageHeading
        title="VLAN Manager"
        description="Real Server membership and authenticated reassignment. Inter-VLAN routing is not provided."
      />
      {mutation.error && (
        <div className="notice" role="alert">
          {mutation.error}
        </div>
      )}
      <Section title="Reassign Agent" icon={<Layers />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Agent
              <select
                data-testid="vlan-node"
                value={nodeId}
                onChange={(event) => setNodeId(event.target.value)}
              >
                <option value="">Select an Agent</option>
                {data.agents.map((agent) => (
                  <option key={agent.id}>{agent.id}</option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Destination VLAN
              <select
                data-testid="vlan-target"
                value={vlanId}
                onChange={(event) => setVlanId(event.target.value)}
              >
                {data.vlans.map((vlan) => (
                  <option key={vlan.id} value={vlan.id}>
                    {vlan.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Button
            data-testid="assign-vlan"
            className="mt-4"
            disabled={mutation.busy || !nodeId}
            onClick={() => void assign()}
          >
            {mutation.busy ? "Applying…" : "Apply VLAN assignment"}
          </Button>
        </div>
      </Section>
      <div className="overview-grid">
        {data.vlans.map((vlan) => {
          const members = data.agents.filter((agent) => agent.vlan === vlan.id);
          return (
            <Section
              key={vlan.id}
              title={vlan.name}
              action={
                <Badge tone={vlan.id === 20 ? "violet" : "cyan"}>
                  {members.length} nodes
                </Badge>
              }
            >
              <div className="p-5" data-testid={`vlan-${vlan.id}`}>
                {members.map((agent) => (
                  <div className="event-row" key={agent.id}>
                    <span className="mono">{agent.id}</span>
                    <span className="mono ml-auto text-muted-foreground">
                      {agent.mac}
                    </span>
                  </div>
                ))}
                {!members.length && <Empty>No assigned Agents.</Empty>}
              </div>
            </Section>
          );
        })}
      </div>
    </>
  );
}

export function AdminSettings() {
  const hasToken = useAdminToken();
  const [value, setValue] = useState("");
  return (
    <>
      <PageHeading
        title="Server Administration"
        description="Administrative credentials stay only in this page session's JavaScript memory."
      />
      <Notice>
        The token is never written to localStorage, sessionStorage, the URL, or
        application logs. The Server remains the authorization authority.
      </Notice>
      <Section title="Administrator token" icon={<KeyRound />}>
        <div className="form-section">
          <label className="field-label max-w-xl">
            X-NetForge-Admin-Token
            <input
              data-testid="admin-token"
              type="password"
              autoComplete="off"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="Enter token explicitly"
            />
          </label>
          <div className="mt-4 flex gap-3">
            <Button
              data-testid="set-admin-token"
              disabled={!value}
              onClick={() => {
                serverAdmin.setToken(value);
                setValue("");
              }}
            >
              Use for this UI session
            </Button>
            <Button
              data-testid="clear-admin-token"
              variant="outline"
              disabled={!hasToken}
              onClick={() => {
                serverAdmin.clearToken();
                setValue("");
              }}
            >
              Forget token
            </Button>
          </div>
          <p className="mt-4 text-sm" data-testid="admin-token-state">
            <Badge tone={hasToken ? "success" : "warning"}>
              {hasToken ? "Token held in memory" : "No token configured"}
            </Badge>
          </p>
        </div>
      </Section>
    </>
  );
}

export function FaultAndNetworkControls() {
  const data = useNetwork();
  const nodes = data.agents;
  const [source, setSource] = useState(nodes[0]?.id ?? "");
  const [destination, setDestination] = useState(
    nodes[1]?.id ?? nodes[0]?.id ?? "",
  );
  const [faultType, setFaultType] = useState<
    "drop_frame" | "drop_ack" | "corrupt_frame"
  >("drop_ack");
  const [frameType, setFrameType] = useState("DATA");
  const [latency, setLatency] = useState("0");
  const [jitter, setJitter] = useState("0");
  const [packetLoss, setPacketLoss] = useState("0");
  const [ber, setBer] = useState("0");
  const mutation = useMutation();
  const validFlow = source && destination && source !== destination;
  const flowFields = (
    <div className="form-grid">
      <label className="field-label">
        Source Agent
        <select
          data-testid="flow-source"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="">Select source</option>
          {nodes.map((node) => (
            <option key={node.id}>{node.id}</option>
          ))}
        </select>
      </label>
      <label className="field-label">
        Destination Agent
        <select
          data-testid="flow-destination"
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
        >
          <option value="">Select destination</option>
          {nodes.map((node) => (
            <option key={node.id}>{node.id}</option>
          ))}
        </select>
      </label>
    </div>
  );
  async function armFault() {
    await mutation.run(() =>
      serverAdmin.createFault({
        fault_type: faultType,
        source_node_id: source,
        destination_node_id: destination,
        frame_type: frameType,
      }),
    );
  }
  async function setCondition() {
    const values = {
      latency: Number(latency),
      jitter: Number(jitter),
      loss: Number(packetLoss),
      bitError: Number(ber),
    };
    if (
      values.latency < 0 ||
      values.latency > 5000 ||
      values.jitter < 0 ||
      values.jitter > 2000 ||
      values.loss < 0 ||
      values.loss > 100 ||
      values.bitError < 0 ||
      values.bitError > 1
    ) {
      mutation.setError("Condition values are outside the documented limits.");
      return;
    }
    await mutation.run(() =>
      serverAdmin.putCondition({
        condition_id: `ui-${source}-${destination}`,
        source_node_id: source,
        destination_node_id: destination,
        latency_ms: values.latency,
        jitter_ms: values.jitter,
        packet_loss: values.loss,
        bit_error_rate: values.bitError,
      }),
    );
  }
  return (
    <>
      <PageHeading
        title="Fault Injection and Network Conditions"
        description="Authenticated controls operate on directed logical NFP flows, not physical WLAN links."
      />
      {mutation.error && (
        <div className="notice" role="alert">
          {mutation.error}
        </div>
      )}
      <Section title="Directed flow" icon={<Cable />}>
        <div className="form-section">
          {flowFields}
          <p className="mt-3 text-xs text-muted-foreground">
            A→B is directional. Pausing it does not close either Agent
            WebSocket.
          </p>
        </div>
      </Section>
      <div className="overview-grid">
        <Section title="One-shot fault rule" icon={<ShieldAlert />}>
          <div className="form-section">
            <div className="form-grid">
              <label className="field-label">
                Action
                <select
                  data-testid="fault-type"
                  value={faultType}
                  onChange={(event) =>
                    setFaultType(event.target.value as typeof faultType)
                  }
                >
                  <option value="drop_ack">Drop Next ACK</option>
                  <option value="drop_frame">Drop Next Frame</option>
                  <option value="corrupt_frame">Corrupt Next Frame</option>
                </select>
              </label>
              <label className="field-label">
                Frame type
                <select
                  data-testid="fault-frame-type"
                  value={frameType}
                  onChange={(event) => setFrameType(event.target.value)}
                >
                  {["DATA", "FILE_START", "FILE_CHUNK", "FILE_END"].map(
                    (item) => (
                      <option key={item}>{item}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              For DATA A→B, Drop Next ACK intercepts the matching ACK travelling
              B→A.
            </p>
            <Button
              data-testid="arm-fault"
              className="mt-4"
              disabled={mutation.busy || !validFlow}
              onClick={() => void armFault()}
            >
              Arm real rule
            </Button>
          </div>
        </Section>
        <Section title="Pause / restore flow" icon={<Cable />}>
          <div className="form-section">
            <p className="text-sm text-muted-foreground">
              Pause and restoration affect exactly the selected direction.
            </p>
            <div className="mt-4 flex gap-3">
              <Button
                data-testid="pause-link"
                disabled={mutation.busy || !validFlow}
                onClick={() =>
                  void mutation.run(() =>
                    serverAdmin.pauseLink(source, destination),
                  )
                }
              >
                Pause {source || "A"}→{destination || "B"}
              </Button>
              <Button
                data-testid="restore-link"
                variant="outline"
                disabled={mutation.busy || !validFlow}
                onClick={() =>
                  void mutation.run(() =>
                    serverAdmin.restoreLink(source, destination),
                  )
                }
              >
                Restore flow
              </Button>
            </div>
          </div>
        </Section>
      </div>
      <Section title="Network conditions" icon={<SlidersHorizontal />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Latency (ms, 0–5000)
              <input
                data-testid="latency"
                type="number"
                min="0"
                max="5000"
                value={latency}
                onChange={(event) => setLatency(event.target.value)}
              />
            </label>
            <label className="field-label">
              Jitter (ms, 0–2000)
              <input
                data-testid="jitter"
                type="number"
                min="0"
                max="2000"
                value={jitter}
                onChange={(event) => setJitter(event.target.value)}
              />
            </label>
            <label className="field-label">
              Packet loss (%, 0–100)
              <input
                data-testid="packet-loss"
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={packetLoss}
                onChange={(event) => setPacketLoss(event.target.value)}
              />
            </label>
            <label className="field-label">
              BER (bit probability, 0–1)
              <input
                data-testid="ber"
                type="number"
                min="0"
                max="1"
                step="any"
                value={ber}
                onChange={(event) => setBer(event.target.value)}
              />
            </label>
          </div>
          <Button
            data-testid="apply-condition"
            className="mt-4"
            disabled={mutation.busy || !validFlow}
            onClick={() => void setCondition()}
          >
            Apply condition
          </Button>
        </div>
      </Section>
      <Section title="Active Server controls">
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>TYPE</th>
                <th>ID / FLOW</th>
                <th>PARAMETERS</th>
                <th>STATE</th>
                <th>ACTION</th>
              </tr>
            </thead>
            <tbody>
              {data.faultRules.map((rule) => (
                <tr key={rule.id} data-testid={`fault-${rule.id}`}>
                  <td>{rule.type}</td>
                  <td className="mono">
                    {rule.id}
                    <br />
                    {rule.source ?? "*"}→{rule.destination ?? "*"}
                  </td>
                  <td>{rule.frameType ?? "Any frame"}</td>
                  <td>
                    <Badge
                      tone={rule.status === "armed" ? "warning" : "success"}
                    >
                      {rule.status}
                    </Badge>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy || rule.status !== "armed"}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.cancelFault(rule.id),
                        )
                      }
                    >
                      <Trash2 />
                      Cancel
                    </Button>
                  </td>
                </tr>
              ))}
              {data.pausedLinks.map((link) => (
                <tr key={`pause-${link.source}-${link.destination}`}>
                  <td>paused link</td>
                  <td className="mono">
                    {link.source ?? "*"}→{link.destination ?? "*"}
                  </td>
                  <td>Logical NFP flow</td>
                  <td>
                    <Badge tone="warning">paused</Badge>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.restoreLink(
                            link.source ?? "",
                            link.destination ?? "",
                          ),
                        )
                      }
                    >
                      Restore
                    </Button>
                  </td>
                </tr>
              ))}
              {data.networkConditions.map((condition) => (
                <tr
                  key={condition.id}
                  data-testid={`condition-${condition.id}`}
                >
                  <td>network condition</td>
                  <td className="mono">
                    {condition.source ?? "*"}→{condition.destination ?? "*"}
                  </td>
                  <td>
                    {condition.latencyMs} ms ± {condition.jitterMs} ms ·{" "}
                    {condition.packetLossPercent}% loss · BER{" "}
                    {condition.bitErrorRate}
                  </td>
                  <td>
                    <Badge tone={condition.active ? "success" : "muted"}>
                      {condition.active ? "active" : "inactive"}
                    </Badge>
                  </td>
                  <td>
                    <Button
                      data-testid={`remove-condition-${condition.id}`}
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.deleteCondition(condition.id),
                        )
                      }
                    >
                      <Trash2 />
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.faultRules.length &&
          !data.pausedLinks.length &&
          !data.networkConditions.length && (
            <Empty>No active controls reported by the Server.</Empty>
          )}
      </Section>
    </>
  );
}
