import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import { serverNavigation } from "@/features/navigation";
import { buildCommunicationFlows } from "@/features/server-dashboard/flow-correlation";
import { CommunicationFlowScreen } from "@/features/server-dashboard/flow-sequence";
import type { NetworkSnapshot } from "@/types/network";

const mockSnapshot: NetworkSnapshot = {
  agents: [
    {
      id: "BROWSER-Alice-111111111111",
      hostname: "browser",
      ip: "127.0.0.1",
      mac: "02:4E:46:00:00:01",
      vlan: 10,
      status: "online",
      heartbeat: "1s",
      duration: "5s",
      sessionId: "10000000-0000-4000-8000-000000000001",
      clientType: "browser",
    },
    {
      id: "BROWSER-Bob-222222222222",
      hostname: "browser",
      ip: "127.0.0.1",
      mac: "02:4E:46:00:00:02",
      vlan: 10,
      status: "online",
      heartbeat: "1s",
      duration: "5s",
      sessionId: "20000000-0000-4000-8000-000000000001",
      clientType: "browser",
    },
  ],
  vlans: [{ id: 10, name: "VLAN 10", tone: "cyan" }],
  macTable: [],
  frames: [],
  events: [],
  serverEvents: [
    {
      id: "ev-mac-1",
      timestamp: "t+1.000s",
      category: "MAC_LEARNED",
      severity: "info",
      message: "MAC learned",
      source: "BROWSER-Alice-111111111111",
      destination: "Server",
      sequence: 1,
      details: {
        session_id: "10000000-0000-4000-8000-000000000001",
        vlan_id: 10,
      },
    },
    {
      id: "ev-mac-2",
      timestamp: "t+1.500s",
      category: "MAC_REFRESHED",
      severity: "info",
      message: "MAC refreshed",
      source: "BROWSER-Alice-111111111111",
      destination: "Server",
      sequence: 2,
      details: {
        session_id: "10000000-0000-4000-8000-000000000001",
        vlan_id: 10,
      },
    },
    {
      id: "ev-rx-1",
      timestamp: "t+2.000s",
      category: "FRAME_RECEIVED",
      severity: "info",
      message: "DATA received",
      source: "BROWSER-Alice-111111111111",
      destination: "Server",
      sequence: 3,
      details: {
        origin_session_id: "10000000-0000-4000-8000-000000000001",
        source_mac: "02:4E:46:00:00:01",
        destination_mac: "02:4E:46:00:00:02",
        vlan_id: 10,
        sequence_number: 1,
        frame_type: "DATA",
      },
    },
  ],
  agentEvents: [],
  faultRules: [],
  pausedLinks: [],
  networkConditions: [],
  serverMetricDetails: {
    filteredFrames: 0,
    floodCopies: 0,
    vlanDrops: 0,
    schedulerCapacity: 64,
    schedulerOverflow: 0,
    schedulerActive: 0,
    rejectedFrames: 0,
    ackDrops: 0,
    corruptedCopies: 0,
    packetLossDrops: 0,
  },
  metrics: {
    connectedAgents: 2,
    onlineNodes: 2,
    vlanMembers: 2,
    learnedMacs: 1,
    frames: 1,
    forwarded: 1,
    flooded: 0,
    faultDrops: 0,
    schedulerQueueDepth: 0,
    agentTransmissions: 1,
    agentNfpBytes: 32,
    rtt: 10,
    throughput: 100,
    retransmissions: 0,
    crcErrors: 0,
    dropped: 0,
    activeTransfers: 0,
    history: [],
  },
  transfers: [],
  experiments: [],
  conditions: { latency: 0, jitter: 0, packetLoss: 0, bitErrorRate: 0 },
  messages: [],
  agentPeers: [],
  agentMessages: [],
  agentFrames: [],
  agentMetricDetails: {
    totalAttempts: 0,
    successfulTransportSends: 0,
    timeouts: 0,
    acksSent: 0,
    acksReceived: 0,
    validAcks: 0,
    rejectedAcks: 0,
    duplicateFrames: 0,
    deliveredTransmissions: 0,
    failedTransmissions: 0,
    payloadBytesTransmitted: 0,
    payloadBytesReceived: 0,
    nfpBytesTransmitted: 0,
    nfpBytesReceived: 0,
    lastRttMs: null,
    averageDeliveryDurationMs: null,
  },
  distributedTelemetry: [],
  distributedTransmissions: [
    {
      id: "tx-flow-1",
      reportingNodeId: "BROWSER-Alice-111111111111",
      reportingSessionId: "10000000-0000-4000-8000-000000000001",
      telemetryStatus: "AVAILABLE",
      originSessionId: "10000000-0000-4000-8000-000000000001",
      sourceMac: "02:4E:46:00:00:01",
      destinationMac: "02:4E:46:00:00:02",
      vlan: 10,
      sequence: 1,
      frameType: "DATA",
      state: "DELIVERED",
      attempts: 1,
      retransmissions: 0,
      rttMs: 10,
      durationMs: 12,
      failureReason: null,
    },
  ],
  distributedTransfers: [],
  agentReportedMetrics: {},
  serverPersistence: null,
  agentPersistence: null,
  connection: "connected",
  connectivity: {
    serverApi: "connected",
    agentApi: "disconnected",
    agentEvents: "disconnected",
    serverError: null,
    agentError: null,
  },
  agentIdentity: null,
  settings: {
    name: "Test",
    address: "127.0.0.1",
    port: "8000",
    apiUrl: "http://127.0.0.1:8001",
    wsUrl: "ws://127.0.0.1:8001/ws/v1/events",
    heartbeat: 1,
    ackTimeout: 1000,
    maxRetries: 3,
    macAging: 60,
  },
  session: "10000000-0000-4000-8000-000000000001",
  version: "1",
  uptime: "10s",
  updatedAt: "now",
};

vi.mock("@/services/network", () => ({
  service: { isMock: false, refresh: async () => undefined },
  useNetwork: () => mockSnapshot,
}));

vi.mock("@/services/server-admin", () => ({
  useAdminToken: () => false,
}));

afterEach(() => {
  cleanup();
});

describe("Server Dashboard UI checks", () => {
  it("groups MAC_LEARNED and MAC_REFRESHED events and renders the MAC context collapsed by default", () => {
    const flows = buildCommunicationFlows(mockSnapshot);
    expect(flows).toHaveLength(1);
    expect(flows[0]?.learningContext).toHaveLength(1);
    expect(flows[0]?.learningContext[0]?.count).toBe(2);

    render(<CommunicationFlowScreen />);
    const details = screen.getByTestId(
      "flow-learning-details",
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details).toHaveTextContent("2 eventos agrupados en 1 sesión(es)");
  });

  it("highlights strictly one active administrative navigation section at a time", async () => {
    const rootRoute = createRootRoute();
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div>Home</div>,
    });
    const serverRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/server",
      component: () => (
        <WorkspaceLayout kind="server" navigation={serverNavigation} />
      ),
    });
    const serverIndexRoute = createRoute({
      getParentRoute: () => serverRoute,
      path: "/",
      component: () => <div>Overview</div>,
    });
    const serverSectionRoute = createRoute({
      getParentRoute: () => serverRoute,
      path: "/$section",
      component: () => <div>Section</div>,
    });
    const routeTree = rootRoute.addChildren([
      indexRoute,
      serverRoute.addChildren([serverIndexRoute, serverSectionRoute]),
    ]);

    for (const initialPath of ["/server", "/server/classroom", "/server/settings"]) {
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [initialPath] }),
      });
      await router.load();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router as never} />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        const activeLinks = document.querySelectorAll(".nav-link.active");
        const ariaCurrentLinks = document.querySelectorAll(
          '.nav-link[aria-current="page"]',
        );
        expect(activeLinks).toHaveLength(1);
        expect(ariaCurrentLinks).toHaveLength(1);
      });
      cleanup();
    }
  });
});
