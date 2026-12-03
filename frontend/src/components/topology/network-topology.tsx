import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BaseEdge,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type NodeProps,
} from "@xyflow/react";
import { Monitor, Radio, Server, Wifi } from "lucide-react";
import { Badge, Details, valueWithUnit } from "@/components/shared/ui";
import { translateClientType, translateNodeStatus } from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import type { Agent, DistributedTelemetryView } from "@/types/network";
import {
  buildTopologyGraph,
  extractLatestFrameActivity,
  vlanColor,
  type TopologyEdgeData,
  type TopologyFrameActivity,
  type TopologyNode,
} from "./topology-model";

const handlePositions = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
} as const;

function NetworkNode({ data }: NodeProps<TopologyNode>) {
  const agent = data.agent;
  const Icon =
    data.kind === "ap"
      ? Wifi
      : data.kind === "server"
        ? Server
        : agent?.clientType === "browser"
          ? Monitor
          : Radio;
  const palette = agent ? vlanColor(agent.vlan) : null;
  return (
    <div
      className={`topo-node ${data.kind} ${data.compact ? "compact" : ""}`}
      style={palette ? { borderColor: palette.stroke } : undefined}
      data-testid={`topology-${data.label}`}
      title={
        data.kind === "ap" && data.apName
          ? `${data.label}: ${data.apName}`
          : data.label
      }
    >
      {data.kind === "ap" ? (
        <Handle
          id="physical-bottom"
          type="source"
          position={Position.Bottom}
        />
      ) : (
        <>
          {data.kind === "server" && (
            <Handle
              id="physical-top"
              type="target"
              position={Position.Top}
            />
          )}
          {Object.entries(handlePositions).map(([side, position]) => (
            <Fragment key={side}>
              <Handle
                id={`logical-${side}`}
                type="source"
                position={position}
              />
              <Handle
                id={`logical-${side}`}
                type="target"
                position={position}
              />
            </Fragment>
          ))}
        </>
      )}
      <div className="node-top">
        <span className="node-icon">
          <Icon />
        </span>
        <span className="truncate">{data.label}</span>
        {agent && (
          <span
            className={`dot ml-auto ${agent.status === "online" ? "text-success" : "text-muted-foreground"}`}
          />
        )}
      </div>
      <div className="node-detail">
        {data.kind === "ap"
          ? (data.apName ?? "Punto de acceso Wi‑Fi físico")
          : agent
            ? agent.mac
            : `Switch lógico NFP · ${data.stats?.online ?? 0}/${data.stats?.total ?? 0} activos`}
      </div>
      {agent && palette && (
        <div className="node-bottom">
          <span className={palette.textClass}>VLAN {agent.vlan}</span>
          <span className="text-muted-foreground">
            {translateClientType(agent.clientType)} ·{" "}
            {translateNodeStatus(agent.status)}
          </span>
        </div>
      )}
      {data.kind === "server" && data.stats && (
        <div className="node-bottom">
          <span className="text-primary">
            Web: {data.stats.browser} · Python: {data.stats.native}
          </span>
          <span className="text-success">{data.stats.total} nodos</span>
        </div>
      )}
      {data.kind === "ap" && (
        <div className="node-bottom">
          <span className="text-muted-foreground">Capa física 802.11</span>
          <span className="text-muted-foreground">Sin conmutación NFP</span>
        </div>
      )}
    </div>
  );
}

const nodeTypes = { network: NetworkNode };

type RoutedTopologyEdge = Edge<TopologyEdgeData, "topology">;

function TopologyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  label,
  labelStyle,
  labelBgStyle,
  style,
  markerStart,
  markerEnd,
  interactionWidth,
}: EdgeProps<RoutedTopologyEdge>) {
  const points = [
    { x: sourceX, y: sourceY },
    ...(data?.routePoints ?? []),
    { x: targetX, y: targetY },
  ];
  const path = points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
  const labelPoint = points[Math.floor(points.length / 2)] ?? {
    x: (sourceX + targetX) / 2,
    y: (sourceY + targetY) / 2,
  };
  return (
    <BaseEdge
      id={id}
      path={path}
      label={label}
      labelX={labelPoint.x}
      labelY={labelPoint.y}
      {...(labelStyle !== undefined ? { labelStyle } : {})}
      {...(labelBgStyle !== undefined ? { labelBgStyle } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(markerStart !== undefined ? { markerStart } : {})}
      {...(markerEnd !== undefined ? { markerEnd } : {})}
      {...(interactionWidth !== undefined ? { interactionWidth } : {})}
    />
  );
}

const edgeTypes = { topology: TopologyEdge };

function matchTelemetry(
  telemetry: readonly DistributedTelemetryView[],
  agent: Agent,
): DistributedTelemetryView | null {
  return (
    telemetry.find(
      (item) =>
        (agent.sessionId && item.sessionId === agent.sessionId) ||
        item.nodeId === agent.id,
    ) ?? null
  );
}

export function NetworkTopology({
  large = false,
  onSelect,
}: {
  large?: boolean;
  onSelect?: (agent: Agent) => void;
}) {
  const data = useNetwork();
  const [selectedKind, setSelectedKind] = useState<
    "ap" | "server" | "agent" | null
  >(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [animatedActivity, setAnimatedActivity] =
    useState<TopologyFrameActivity | null>(null);
  const lastSeenEventIdRef = useRef<string | null>(null);

  const latestActivity = useMemo(
    () => extractLatestFrameActivity(data.serverEvents, data.agents),
    [data.agents, data.serverEvents],
  );

  // Dispara animación breve únicamente cuando llega un evento real correlacionado nuevo
  useEffect(() => {
    if (!latestActivity) {
      lastSeenEventIdRef.current = null;
      setAnimatedActivity(null);
      return;
    }
    if (lastSeenEventIdRef.current === latestActivity.eventId) {
      return;
    }
    lastSeenEventIdRef.current = latestActivity.eventId;
    setAnimatedActivity(latestActivity);
    const timer = setTimeout(() => {
      setAnimatedActivity((current) =>
        current?.eventId === latestActivity.eventId ? null : current,
      );
    }, 2200);
    return () => clearTimeout(timer);
  }, [latestActivity]);

  const apName =
    import.meta.env["VITE_NETFORGE_CLASSROOM_AP_NAME"] ??
    "WLAN del laboratorio (AP declarado)";

  const { nodes, edges } = useMemo(
    () =>
      buildTopologyGraph({
        agents: data.agents,
        pausedLinks: data.pausedLinks,
        networkConditions: data.networkConditions,
        apName,
        activeActivity: animatedActivity,
      }),
    [
      animatedActivity,
      apName,
      data.agents,
      data.networkConditions,
      data.pausedLinks,
    ],
  );

  const deviceSummary = useMemo(() => {
    const total = data.agents.length;
    const online = data.agents.filter((a) => a.status === "online").length;
    const browser = data.agents.filter((a) => a.clientType === "browser").length;
    const native = data.agents.filter((a) => a.clientType === "native").length;
    const vlans = [...new Set(data.agents.map((a) => a.vlan))].sort(
      (a, b) => a - b,
    );
    return { total, online, browser, native, vlans };
  }, [data.agents]);

  const inspectedAgent = useMemo(
    () =>
      selectedAgentId
        ? data.agents.find((item) => item.id === selectedAgentId) ?? null
        : null,
    [data.agents, selectedAgentId],
  );
  const inspectedTelemetry = inspectedAgent
    ? matchTelemetry(data.distributedTelemetry, inspectedAgent)
    : null;

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground"
        data-testid="topology-device-counts"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Dispositivos: <strong className="mono">{deviceSummary.total}</strong>{" "}
            ({deviceSummary.online} en línea)
          </span>
          <span>Browser: {deviceSummary.browser}</span>
          <span>Native: {deviceSummary.native}</span>
          {deviceSummary.vlans.map((vlanId) => {
            const palette = vlanColor(vlanId);
            return (
              <Badge key={vlanId} tone={palette.badgeTone}>
                VLAN {vlanId}
              </Badge>
            );
          })}
        </div>
        {latestActivity && (
          <span
            className="mono text-[11px]"
            data-testid="topology-activity-indicator"
          >
            Última trama: {latestActivity.frameType}
            {latestActivity.sequenceNumber !== null
              ? ` #${latestActivity.sequenceNumber}`
              : ""}{" "}
            ({latestActivity.sourceNodeId ?? "?"} →{" "}
            {latestActivity.targetNodeIds.join(", ") || "VLAN"})
          </span>
        )}
      </div>

      <div className={`topology ${large ? "large" : ""}`}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.3}
          maxZoom={2}
          nodesDraggable
          onNodeClick={(_, node) => {
            if (node.data.kind === "agent" && node.data.agent) {
              setSelectedKind("agent");
              setSelectedAgentId(node.data.agent.id);
              onSelect?.(node.data.agent);
            } else {
              setSelectedKind(node.data.kind);
              setSelectedAgentId(null);
            }
          }}
        >
          <Background gap={19} size={1} color="var(--border)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>

      <div className="legend">
        <span>
          <i className="legend-line" /> Enlace físico declarado (WLAN / AP)
        </span>
        <span>
          <i className="legend-line logical" /> Enlace lógico NFP (color por VLAN)
        </span>
        <span className="text-warning">Discontinuo amarillo = flujo pausado</span>
        <span className="text-primary">
          Actividad real: origen → Servidor → destino
        </span>
        <span className="text-muted-foreground">
          No es un mapa físico de radio WLAN · Clic en un nodo para inspeccionar
        </span>
      </div>

      {selectedKind === "ap" && (
        <div
          className="border-t border-border bg-background/60 px-4 py-3 text-xs"
          data-testid="topology-node-inspector"
        >
          <strong className="text-foreground">AP físico declarado: {apName}</strong>
          <p className="mt-1 text-muted-foreground">
            Infraestructura física Wi‑Fi/Ethernet declarada sobre la que los
            dispositivos alcanzan al Servidor NetForge por WebSocket. El switching
            de tramas NFP ocurre en la capa lógica del Servidor, no en este AP.
          </p>
        </div>
      )}

      {selectedKind === "server" && (
        <div
          className="border-t border-border bg-background/60 px-4 py-3 text-xs"
          data-testid="topology-node-inspector"
        >
          <strong className="text-foreground">
            Servidor NetForge · Switch lógico NFP
          </strong>
          <p className="mt-1 text-muted-foreground">
            Recibe tramas binarias NFP sobre WebSocket, aprende direcciones MAC
            virtuales en memoria, segmenta por VLAN lógica y reenvía o inunda
            tramas según la tabla MAC activa.
          </p>
          <Details
            items={{
              "Agentes conectados": deviceSummary.total,
              "MACs aprendidas": data.metrics.learnedMacs,
              "Tramas observadas": data.metrics.frames,
              "Tramas reenviadas": data.metrics.forwarded,
              "Copias por inundación": data.metrics.flooded,
              "Descartes VLAN": data.serverMetricDetails.vlanDrops,
            }}
          />
        </div>
      )}

      {selectedKind === "agent" && inspectedAgent && !onSelect && (
        <div
          className="border-t border-border bg-background/60 px-4 py-3 text-xs"
          data-testid="topology-node-inspector"
        >
          <strong className="text-foreground">
            Nodo seleccionado: {inspectedAgent.id}
          </strong>
          <Details
            items={{
              "Node ID": inspectedAgent.id,
              "MAC virtual": inspectedAgent.mac,
              VLAN: inspectedAgent.vlan,
              Sesión: inspectedAgent.sessionId ?? "No disponible",
              "IP observada": inspectedAgent.ip,
              "Tipo de cliente": translateClientType(inspectedAgent.clientType),
              Estado: translateNodeStatus(inspectedAgent.status),
              "RTT promedio": valueWithUnit(
                typeof inspectedTelemetry?.metrics?.["average_rtt_ms"] ===
                  "number"
                  ? inspectedTelemetry.metrics["average_rtt_ms"]
                  : null,
                "ms",
              ),
              Retransmisiones:
                inspectedTelemetry?.metrics?.["retransmissions"] ??
                "No reportado",
              "Errores CRC":
                inspectedTelemetry?.metrics?.["crc_errors"] ?? "No reportado",
            }}
          />
        </div>
      )}
    </>
  );
}
