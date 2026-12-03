import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkTopology } from "@/components/topology/network-topology";
import { createMockSnapshot } from "@/services/mock/fixtures";
import type { Agent, NetworkSnapshot } from "@/types/network";

const topologyState = vi.hoisted(() => ({
  snapshot: null as NetworkSnapshot | null,
}));

vi.mock("@/services/network", () => ({
  useNetwork: () => topologyState.snapshot,
}));

vi.mock("@xyflow/react", () => ({
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: {
    Top: "top",
    Right: "right",
    Bottom: "bottom",
    Left: "left",
  },
  ReactFlow: ({
    nodes,
    edges,
    onNodeClick,
    fitView,
    children,
  }: {
    nodes: Array<{ id: string; data: unknown }>;
    edges: Array<{ id: string; animated?: boolean }>;
    onNodeClick: (event: unknown, node: unknown) => void;
    fitView?: boolean;
    children?: ReactNode;
  }) => (
    <div data-testid="mock-react-flow" data-fit-view={String(Boolean(fitView))}>
      {nodes.map((node) => (
        <button
          key={node.id}
          data-testid={`mock-flow-node-${node.id}`}
          onClick={() => onNodeClick({}, node)}
        >
          {node.id}
        </button>
      ))}
      {edges.map((edge) => (
        <span
          key={edge.id}
          data-testid={`mock-flow-edge-${edge.id}`}
          data-animated={String(Boolean(edge.animated))}
        />
      ))}
      {children}
    </div>
  ),
  Background: () => null,
  Controls: () => <button aria-label="Centrar y ajustar topología" />,
  Handle: () => null,
  BaseEdge: () => null,
}));

function agent(id: string, index: number): Agent {
  return {
    id,
    hostname: id,
    ip: `192.168.1.${index + 10}`,
    mac: `02:4E:46:00:00:${String(index).padStart(2, "0")}`,
    vlan: index % 2 === 0 ? 10 : 20,
    status: "online",
    heartbeat: "t+1.000s",
    duration: "desde t+0.000s",
    sessionId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    clientType: index % 2 === 0 ? "browser" : "native",
  };
}

function snapshotWith(agents: Agent[]): NetworkSnapshot {
  return {
    ...createMockSnapshot(),
    agents,
    serverEvents: [],
    pausedLinks: [],
    networkConditions: [],
    distributedTelemetry: [],
  };
}

beforeEach(() => {
  topologyState.snapshot = snapshotWith([agent("NODE-A", 1)]);
});

describe("NetworkTopology selection and real activity", () => {
  it("preserves the selected agent across telemetry updates and removes stale inspection", () => {
    const { rerender } = render(<NetworkTopology />);
    fireEvent.click(screen.getByTestId("mock-flow-node-NODE-A"));
    expect(screen.getByTestId("topology-node-inspector")).toHaveTextContent(
      "Nodo seleccionado: NODE-A",
    );

    topologyState.snapshot = {
      ...topologyState.snapshot!,
      agents: [
        {
          ...topologyState.snapshot!.agents[0]!,
          heartbeat: "t+99.000s",
        },
      ],
      distributedTelemetry: [
        {
          sessionId: topologyState.snapshot!.agents[0]!.sessionId!,
          nodeId: "NODE-A",
          virtualMac: topologyState.snapshot!.agents[0]!.mac,
          vlan: topologyState.snapshot!.agents[0]!.vlan,
          processInstanceId: null,
          reportSequence: 2,
          measurementTimestamp: null,
          receivedAt: null,
          ageSeconds: 0,
          status: "AVAILABLE",
          metrics: { average_rtt_ms: 12.5 },
        },
      ],
    };
    rerender(<NetworkTopology />);
    expect(screen.getByTestId("topology-node-inspector")).toHaveTextContent(
      "Nodo seleccionado: NODE-A",
    );
    expect(screen.getByText("12.5 ms")).toBeInTheDocument();

    topologyState.snapshot = {
      ...topologyState.snapshot!,
      agents: [],
      distributedTelemetry: [],
    };
    rerender(<NetworkTopology />);
    expect(screen.queryByTestId("topology-node-inspector")).toBeNull();
  });

  it("keeps fit controls and animates only links backed by a real event", () => {
    const source = agent("NODE-A", 1);
    const target = agent("NODE-B", 2);
    topologyState.snapshot = {
      ...snapshotWith([source, target]),
      serverEvents: [
        {
          id: "event-1",
          timestamp: "t+2.000s",
          category: "FRAME_FORWARDED",
          severity: "info",
          message: "forwarded",
          source: source.id,
          destination: target.id,
          sequence: 1,
          details: {
            ingress_port: source.sessionId,
            egress_ports: [target.sessionId],
            source_mac: source.mac,
            destination_mac: target.mac,
            frame_type: "DATA",
            sequence_number: 7,
            vlan_id: 10,
          },
        },
      ],
    };

    render(<NetworkTopology />);

    expect(screen.getByTestId("mock-react-flow")).toHaveAttribute(
      "data-fit-view",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Centrar y ajustar topología" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("topology-activity-indicator")).toHaveTextContent(
      "DATA #7",
    );
    expect(screen.getByTestId("mock-flow-edge-logical-NODE-A")).toHaveAttribute(
      "data-animated",
      "true",
    );
    expect(screen.getByTestId("mock-flow-edge-logical-NODE-B")).toHaveAttribute(
      "data-animated",
      "true",
    );
  });
});
