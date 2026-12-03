import { MarkerType, type Edge, type Node } from "@xyflow/react";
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
  compact?: boolean;
  ringIndex?: number;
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

export interface TopologyRoutePoint {
  readonly x: number;
  readonly y: number;
}

export type TopologyEdgeData = {
  logical?: boolean;
  routePoints?: readonly TopologyRoutePoint[];
  [key: string]: unknown;
};

export const TOPOLOGY_NODE_SIZES = {
  agent: { width: 164, height: 94 },
  compactAgent: { width: 136, height: 76 },
  server: { width: 196, height: 96 },
  ap: { width: 196, height: 90 },
} as const;

const SERVER_CENTER = { x: 0, y: 0 } as const;
const AP_CENTER = { x: 0, y: -178 } as const;
const TOP_RESERVED_HALF_ANGLE = 0.43;
const BOTTOM_RESERVED_HALF_ANGLE = 0.34;
const TAU = Math.PI * 2;
const USABLE_ANGLE = TAU - 2 * (TOP_RESERVED_HALF_ANGLE + BOTTOM_RESERVED_HALF_ANGLE);

type NodeSide = "top" | "right" | "bottom" | "left";

function oppositeSide(side: NodeSide): NodeSide {
  switch (side) {
    case "top":
      return "bottom";
    case "right":
      return "left";
    case "bottom":
      return "top";
    case "left":
      return "right";
  }
}

function sideForAngle(angle: number): NodeSide {
  const x = Math.cos(angle);
  const y = Math.sin(angle);
  if (Math.abs(x) > Math.abs(y)) return x >= 0 ? "right" : "left";
  return y >= 0 ? "bottom" : "top";
}

function positionFromCenter(
  center: TopologyRoutePoint,
  size: { readonly width: number; readonly height: number },
) {
  return {
    x: center.x - size.width / 2,
    y: center.y - size.height / 2,
  };
}

function angleAt(index: number, count: number): number {
  const rightArc = Math.PI - TOP_RESERVED_HALF_ANGLE - BOTTOM_RESERVED_HALF_ANGLE;
  const distance = ((index + 0.5) / count) * USABLE_ANGLE;
  if (distance < rightArc) {
    return -Math.PI / 2 + TOP_RESERVED_HALF_ANGLE + distance;
  }
  return Math.PI / 2 + BOTTOM_RESERVED_HALF_ANGLE + (distance - rightArc);
}

function ringCapacity(radius: number, minimumSeparation: number): number {
  const ratio = Math.min(1, minimumSeparation / (2 * radius));
  const minimumAngle = 2 * Math.asin(ratio);
  return Math.max(1, Math.floor(USABLE_ANGLE / minimumAngle));
}

function initialRadius(minimumSeparation: number, desiredCapacity: number): number {
  const angle = USABLE_ANGLE / Math.max(1, desiredCapacity);
  const required = minimumSeparation / (2 * Math.sin(angle / 2));
  return Math.ceil(Math.max(300, required));
}

function routedArc(
  laneRadius: number,
  targetAngle: number,
  startAngle = Math.PI / 2,
): TopologyRoutePoint[] {
  const delta = targetAngle - startAngle;
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 18)));
  const points: TopologyRoutePoint[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const angle = startAngle + (delta * step) / steps;
    points.push({
      x: SERVER_CENTER.x + Math.cos(angle) * laneRadius,
      y: SERVER_CENTER.y + Math.sin(angle) * laneRadius,
    });
  }
  return points;
}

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
  const onlineCount = orderedAgents.filter((a) => a.status === "online").length;
  const browserCount = orderedAgents.filter(
    (a) => a.clientType === "browser",
  ).length;
  const nativeCount = orderedAgents.filter(
    (a) => a.clientType === "native",
  ).length;

  const compact = orderedAgents.length > 10;
  const agentSize = compact
    ? TOPOLOGY_NODE_SIZES.compactAgent
    : TOPOLOGY_NODE_SIZES.agent;
  const minimumSeparation =
    Math.hypot(agentSize.width, agentSize.height) + (compact ? 38 : 44);
  const desiredFirstRing = Math.min(orderedAgents.length, compact ? 12 : 10);
  const firstRadius = initialRadius(minimumSeparation, desiredFirstRing);
  const radialStep = Math.ceil(minimumSeparation + (compact ? 24 : 30));

  const rings: Array<{ radius: number; agents: Agent[] }> = [];
  let offset = 0;
  let radius = firstRadius;
  while (offset < orderedAgents.length) {
    const capacity = ringCapacity(radius, minimumSeparation);
    const ringAgents = orderedAgents.slice(offset, offset + capacity);
    rings.push({ radius, agents: ringAgents });
    offset += ringAgents.length;
    radius += radialStep;
  }

  const agentNodes: TopologyNode[] = [];
  const agentPlacement = new Map<
    string,
    { angle: number; radius: number; ringIndex: number; routeStartAngle: number }
  >();
  for (let ringIndex = 0; ringIndex < rings.length; ringIndex += 1) {
    const ring = rings[ringIndex]!;
    for (let idx = 0; idx < ring.agents.length; idx += 1) {
      const agent = ring.agents[idx]!;
      const angle = angleAt(idx, ring.agents.length);
      const center = {
        x: SERVER_CENTER.x + Math.cos(angle) * ring.radius,
        y: SERVER_CENTER.y + Math.sin(angle) * ring.radius,
      };
      const routeOffset =
        ring.agents.length <= 1
          ? 0
          : ((idx / (ring.agents.length - 1)) * 2 - 1) * 0.11;
      agentPlacement.set(agent.id, {
        angle,
        radius: ring.radius,
        ringIndex,
        routeStartAngle: Math.PI / 2 + routeOffset,
      });
      agentNodes.push({
        id: agent.id,
        type: "network",
        position: positionFromCenter(center, agentSize),
        style: { width: agentSize.width, height: agentSize.height },
        data: {
          label: agent.id,
          kind: "agent",
          agent,
          compact,
          ringIndex,
        },
      });
    }
  }

  const nodes: TopologyNode[] = [
    {
      id: "ap-physical",
      type: "network",
      position: positionFromCenter(AP_CENTER, TOPOLOGY_NODE_SIZES.ap),
      style: {
        width: TOPOLOGY_NODE_SIZES.ap.width,
        height: TOPOLOGY_NODE_SIZES.ap.height,
      },
      data: {
        label: "AP físico declarado",
        kind: "ap",
        apName,
      },
    },
    {
      id: "netforge-server",
      type: "network",
      position: positionFromCenter(
        SERVER_CENTER,
        TOPOLOGY_NODE_SIZES.server,
      ),
      style: {
        width: TOPOLOGY_NODE_SIZES.server.width,
        height: TOPOLOGY_NODE_SIZES.server.height,
      },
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
    sourceHandle: "physical-bottom",
    targetHandle: "physical-top",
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
    const placement = agentPlacement.get(agent.id)!;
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
    const activityDescription = `${activityPrefix}${
      activeActivity?.sequenceNumber !== null && activeActivity?.sequenceNumber !== undefined
        ? ` seq ${activeActivity.sequenceNumber}`
        : ""
    }`;
    const activityLabel =
      hasRealActivity && activeActivity
        ? isSourceActive
          ? `${activityDescription} → Servidor`
          : `Servidor → ${activityDescription}`
        : undefined;

    const palette = vlanColor(agent.vlan);
    const stroke = paused
      ? "var(--warning)"
      : hasRealActivity
        ? isAck
          ? "var(--success)"
          : "var(--primary)"
        : palette.stroke;

    const serverSide = sideForAngle(placement.angle);
    const agentSide = oppositeSide(serverSide);
    const routePoints =
      placement.ringIndex === 0
        ? undefined
        : routedArc(
            placement.radius - radialStep / 2,
            placement.angle,
            placement.routeStartAngle,
          );
    const sourceIsAgent = isSourceActive;

    return {
      id: `logical-${agent.id}`,
      source: sourceIsAgent ? agent.id : "netforge-server",
      target: sourceIsAgent ? "netforge-server" : agent.id,
      sourceHandle: sourceIsAgent
        ? `logical-${agentSide}`
        : `logical-${routePoints ? "bottom" : serverSide}`,
      targetHandle: sourceIsAgent
        ? `logical-${routePoints ? "bottom" : serverSide}`
        : `logical-${agentSide}`,
      type: "topology",
      animated: hasRealActivity || (conditioned && !paused),
      ...(hasRealActivity
        ? {
            markerEnd: {
              type: MarkerType.ArrowClosed,
              color: stroke,
              width: 14,
              height: 14,
            },
          }
        : {}),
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
      data: {
        logical: true,
        routePoints:
          sourceIsAgent && routePoints
            ? [...routePoints].reverse()
            : routePoints,
      },
    };
  });

  return { nodes, edges: [physicalEdge, ...logicalEdges] };
}
