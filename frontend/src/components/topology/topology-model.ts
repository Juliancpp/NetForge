import type { Edge, Node } from "@xyflow/react";
import type {
  Agent,
  NetworkConditionView,
  NetworkEvent,
  PausedLinkView,
} from "@/types/network";

export type TopologyNodeKind = "ap" | "server" | "agent";

export type TopologyData = {
  label: string;
  kind: TopologyNodeKind;
  agent?: Agent;
  apName?: string;
  stats?: {
    total: number;
    online: number;
    browser: number;
    native: number;
  };
  [key: string]: unknown;
};

export type TopologyNode = Node<TopologyData, "network">;

export interface TopologyFrameActivity {
  readonly eventId: string;
  readonly eventSequence: number;
  readonly frameType: "DATA" | "ACK" | string;
  readonly sequenceNumber: number | null;
  readonly vlanId: number | null;
  readonly sourceNodeId: string | null;
  readonly targetNodeIds: readonly string[];
  readonly action: "forward" | "flood" | "received" | "drop";
}

export function vlanColor(vlanId: number): {
  stroke: string;
  textClass: string;
  badgeTone: "cyan" | "violet" | "warning" | "success";
} {
  if (vlanId === 20) {
    return {
      stroke: "var(--violet)",
      textClass: "text-violet",
      badgeTone: "violet",
    };
  }
  if (vlanId === 30) {
    return {
      stroke: "var(--warning)",
      textClass: "text-warning",
      badgeTone: "warning",
    };
  }
  if (vlanId !== 10 && vlanId % 3 === 0) {
    return {
      stroke: "var(--success)",
      textClass: "text-success",
      badgeTone: "success",
    };
  }
  return {
    stroke: "var(--primary)",
    textClass: "text-primary",
    badgeTone: "cyan",
  };
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Extrae únicamente la actividad real más reciente de tramas DATA/ACK observada en
 * los eventos del servidor. No inventa ni simula tráfico cuando no existen eventos.
 */
export function extractLatestFrameActivity(
  serverEvents: readonly NetworkEvent[],
  agents: readonly Agent[],
): TopologyFrameActivity | null {
  const bySession = new Map<string, string>();
  const byMac = new Map<string, string>();
  for (const agent of agents) {
    if (agent.sessionId) bySession.set(agent.sessionId, agent.id);
    byMac.set(agent.mac.toUpperCase(), agent.id);
  }

  for (const event of serverEvents) {
    if (
      event.category !== "FRAME_FORWARDED" &&
      event.category !== "FRAME_FLOODED" &&
      event.category !== "FRAME_RECEIVED" &&
      event.category !== "VLAN_DROP"
    ) {
      continue;
    }
    const details = event.details;
    const frameType = asString(details["frame_type"]) ?? "DATA";
    const ingressSession = asString(details["ingress_port"]);
    const sourceMac = asString(details["source_mac"])?.toUpperCase();
    const destinationMac = asString(details["destination_mac"])?.toUpperCase();
    const sourceNodeId =
      (ingressSession ? bySession.get(ingressSession) : null) ??
      (sourceMac ? byMac.get(sourceMac) : null) ??
      (event.source !== "Server" ? event.source : null);

    const egressRaw = details["egress_ports"];
    const targetNodeIds: string[] = [];
    if (Array.isArray(egressRaw)) {
      for (const port of egressRaw) {
        if (typeof port === "string") {
          const resolved = bySession.get(port);
          if (resolved && !targetNodeIds.includes(resolved)) {
            targetNodeIds.push(resolved);
          }
        }
      }
    }
    if (!targetNodeIds.length && destinationMac) {
      const resolvedDest = byMac.get(destinationMac);
      if (resolvedDest) targetNodeIds.push(resolvedDest);
    }
    if (!sourceNodeId && !targetNodeIds.length) continue;

    return {
      eventId: event.id,
      eventSequence: event.sequence,
      frameType,
      sequenceNumber: asNumber(details["sequence_number"]),
      vlanId: asNumber(details["vlan_id"]),
      sourceNodeId,
      targetNodeIds,
      action:
        event.category === "FRAME_FLOODED"
          ? "flood"
          : event.category === "VLAN_DROP"
            ? "drop"
            : event.category === "FRAME_RECEIVED"
              ? "received"
              : "forward",
    };
  }
  return null;
}

export function buildTopologyGraph(params: {
  agents: readonly Agent[];
  pausedLinks: readonly PausedLinkView[];
  networkConditions: readonly NetworkConditionView[];
  apName: string;
  activeActivity: TopologyFrameActivity | null;
}): { nodes: TopologyNode[]; edges: Edge[] } {
  const { agents, pausedLinks, networkConditions, apName, activeActivity } =
    params;
  const orderedAgents = [...agents].sort(
    (a, b) => a.vlan - b.vlan || a.id.localeCompare(b.id),
  );
  const vlanIds = [...new Set(orderedAgents.map((item) => item.vlan))];
  const onlineCount = orderedAgents.filter((a) => a.status === "online").length;
  const browserCount = orderedAgents.filter(
    (a) => a.clientType === "browser",
  ).length;
  const nativeCount = orderedAgents.filter(
    (a) => a.clientType === "native",
  ).length;

  // Distribución ordenada por grupo de VLAN para mantener legibilidad con múltiples participantes
  const agentsByVlan = new Map<number, Agent[]>();
  for (const agent of orderedAgents) {
    const group = agentsByVlan.get(agent.vlan) ?? [];
    group.push(agent);
    agentsByVlan.set(agent.vlan, group);
  }

  const columnsFor = (count: number) =>
    count <= 3
      ? Math.max(1, count)
      : Math.min(8, Math.ceil(Math.sqrt(count * 1.6)));

  const groupWidths = vlanIds.map((vlan) => {
    const count = agentsByVlan.get(vlan)?.length ?? 1;
    const cols = columnsFor(count);
    return cols * 196;
  });
  const totalWidth = Math.max(
    460,
    groupWidths.reduce((sum, width) => sum + width, 0) +
      Math.max(0, vlanIds.length - 1) * 60,
  );
  const centerX = Math.round(totalWidth / 2) - 90;

  let cursorX = 20;
  const agentNodes: TopologyNode[] = [];
  for (let vlanIndex = 0; vlanIndex < vlanIds.length; vlanIndex += 1) {
    const vlan = vlanIds[vlanIndex]!;
    const group = agentsByVlan.get(vlan) ?? [];
    const cols = columnsFor(group.length);
    for (let idx = 0; idx < group.length; idx += 1) {
      const agent = group[idx]!;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      agentNodes.push({
        id: agent.id,
        type: "network",
        position: {
          x: cursorX + col * 196,
          y: 330 + row * 128,
        },
        data: { label: agent.id, kind: "agent", agent },
      });
    }
    cursorX += (groupWidths[vlanIndex] ?? 196) + 60;
  }

  const nodes: TopologyNode[] = [
    {
      id: "ap-physical",
      type: "network",
      position: { x: centerX, y: 20 },
      data: {
        label: "AP físico declarado",
        kind: "ap",
        apName,
      },
    },
    {
      id: "netforge-server",
      type: "network",
      position: { x: centerX, y: 155 },
      data: {
        label: "Servidor NetForge",
        kind: "server",
        stats: {
          total: orderedAgents.length,
          online: onlineCount,
          browser: browserCount,
          native: nativeCount,
        },
      },
    },
    ...agentNodes,
  ];

  const physicalEdge: Edge = {
    id: "physical-wlan-ap",
    source: "ap-physical",
    target: "netforge-server",
    type: "smoothstep",
    animated: false,
    label: "WLAN física declarada",
    labelStyle: { fill: "var(--muted-foreground)", fontSize: 9 },
    labelBgStyle: { fill: "var(--card)", fillOpacity: 0.9 },
    style: {
      stroke: "var(--physical-link)",
      strokeWidth: 1.5,
      strokeDasharray: "4 4",
    },
  };

  const logicalEdges: Edge[] = orderedAgents.map((agent) => {
    const paused = pausedLinks.some(
      (link) =>
        (link.source === agent.id || link.source === null) &&
        (link.destination === agent.id || link.destination === null),
    );
    const conditioned = networkConditions.some(
      (condition) =>
        condition.active &&
        (condition.source === agent.id || condition.destination === agent.id),
    );
    const isSourceActive =
      activeActivity !== null && activeActivity.sourceNodeId === agent.id;
    const isTargetActive =
      activeActivity !== null &&
      activeActivity.targetNodeIds.includes(agent.id);
    const hasRealActivity = !paused && (isSourceActive || isTargetActive);
    const isAck = activeActivity?.frameType === "ACK";
    const activityPrefix = isAck ? "ACK" : activeActivity?.frameType ?? "DATA";
    const activityRole = isSourceActive ? "→" : "←";
    const activityLabel =
      hasRealActivity && activeActivity
        ? `${activityRole} ${activityPrefix}${activeActivity.sequenceNumber !== null ? ` seq ${activeActivity.sequenceNumber}` : ""}`
        : undefined;

    const palette = vlanColor(agent.vlan);
    const stroke = paused
      ? "var(--warning)"
      : hasRealActivity
        ? isAck
          ? "var(--success)"
          : "var(--primary)"
        : palette.stroke;

    return {
      id: `logical-${agent.id}`,
      source: "netforge-server",
      target: agent.id,
      type: "smoothstep",
      animated: hasRealActivity || (conditioned && !paused),
      label: paused
        ? "Flujo pausado"
        : activityLabel ?? (conditioned ? "Condición activa" : undefined),
      labelStyle: {
        fill: hasRealActivity ? stroke : "var(--muted-foreground)",
        fontSize: 9,
        fontWeight: hasRealActivity ? 600 : 400,
      },
      labelBgStyle: { fill: "var(--card)", fillOpacity: 0.92 },
      style: {
        stroke,
        strokeWidth: hasRealActivity ? 2.8 : 1.6,
        strokeDasharray: paused ? "6 5" : undefined,
      },
    };
  });

  return { nodes, edges: [physicalEdge, ...logicalEdges] };
}
