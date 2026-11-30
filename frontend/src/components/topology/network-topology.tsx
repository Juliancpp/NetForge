import { useMemo } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Monitor, Server } from "lucide-react";
import { useNetwork } from "@/services/network";
import type { Agent } from "@/types/network";

type TopologyData = {
  label: string;
  kind: "server" | "agent";
  agent?: Agent;
  [key: string]: unknown;
};
type TopologyNode = Node<TopologyData, "network">;

function NetworkNode({ data }: NodeProps<TopologyNode>) {
  const Icon = data.kind === "server" ? Server : Monitor;
  const agent = data.agent;
  return (
    <div
      className={`topo-node ${data.kind}`}
      data-testid={`topology-${data.label}`}
    >
      <Handle type="target" position={Position.Top} />
      <div className="node-top">
        <span className="node-icon">
          <Icon />
        </span>
        {data.label}
        {agent && (
          <span
            className={`dot ml-auto ${agent.status === "online" ? "text-success" : "text-muted-foreground"}`}
          />
        )}
      </div>
      <div className="node-detail">
        {agent ? agent.mac : "NFP logical switch"}
      </div>
      {agent && (
        <div className="node-bottom">
          <span className={agent.vlan === 20 ? "text-violet" : "text-primary"}>
            VLAN {agent.vlan}
          </span>
          <span className="text-muted-foreground">{agent.status}</span>
        </div>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { network: NetworkNode };

export function NetworkTopology({
  large = false,
  onSelect,
}: {
  large?: boolean;
  onSelect?: (agent: Agent) => void;
}) {
  const data = useNetwork();
  const orderedAgents = useMemo(
    () =>
      [...data.agents].sort(
        (a, b) => a.vlan - b.vlan || a.id.localeCompare(b.id),
      ),
    [data.agents],
  );
  const nodes = useMemo<TopologyNode[]>(() => {
    const vlanColumns = new Map<number, number>();
    const vlanIds = [...new Set(orderedAgents.map((item) => item.vlan))];
    return [
      {
        id: "netforge-server",
        type: "network",
        position: { x: 330, y: 20 },
        data: { label: "NetForge Server", kind: "server" },
      },
      ...orderedAgents.map((agent) => {
        const column = vlanColumns.get(agent.vlan) ?? 0;
        vlanColumns.set(agent.vlan, column + 1);
        return {
          id: agent.id,
          type: "network" as const,
          position: {
            x: 30 + vlanIds.indexOf(agent.vlan) * 340 + column * 190,
            y: 270 + column * 25,
          },
          data: { label: agent.id, kind: "agent" as const, agent },
        };
      }),
    ];
  }, [orderedAgents]);
  const edges = useMemo<Edge[]>(
    () =>
      orderedAgents.map((agent) => {
        const paused = data.pausedLinks.some(
          (link) =>
            (link.source === agent.id || link.source === null) &&
            (link.destination === agent.id || link.destination === null),
        );
        const conditioned = data.networkConditions.some(
          (condition) =>
            condition.active &&
            (condition.source === agent.id ||
              condition.destination === agent.id),
        );
        return {
          id: `logical-${agent.id}`,
          source: "netforge-server",
          target: agent.id,
          type: "smoothstep",
          animated: conditioned && !paused,
          label: paused
            ? "paused flow"
            : conditioned
              ? "conditioned flow"
              : undefined,
          style: {
            stroke: paused
              ? "var(--warning)"
              : agent.vlan === 20
                ? "var(--violet)"
                : "var(--primary)",
            strokeWidth: 1.5,
            strokeDasharray: paused ? "6 5" : undefined,
          },
        };
      }),
    [data.networkConditions, data.pausedLinks, orderedAgents],
  );
  return (
    <>
      <div className={`topology ${large ? "large" : ""}`}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.3}
          maxZoom={2}
          nodesDraggable
          onNodeClick={(_, node) => {
            const agent = node.data.agent;
            if (agent) onSelect?.(agent);
          }}
        >
          <Background gap={19} size={1} color="var(--border)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <div className="legend">
        <span>
          <i className="legend-line logical" /> Logical NFP connection
        </span>
        <span className="text-warning">Dashed = directed flow paused</span>
        <span className="text-muted-foreground">Not a physical WLAN map</span>
      </div>
    </>
  );
}
