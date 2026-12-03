import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AdminSettings,
  FaultAndNetworkControls,
  VlanManager,
} from "@/features/server-dashboard/administration";

const mocks = vi.hoisted(() => ({
  assignVlan: vi.fn().mockResolvedValue(undefined),
  createFault: vi.fn().mockResolvedValue(undefined),
  cancelFault: vi.fn().mockResolvedValue(undefined),
  pauseLink: vi.fn().mockResolvedValue(undefined),
  restoreLink: vi.fn().mockResolvedValue(undefined),
  putCondition: vi.fn().mockResolvedValue(undefined),
  deleteCondition: vi.fn().mockResolvedValue(undefined),
  authenticate: vi.fn().mockResolvedValue(true),
  logout: vi.fn(),
  session: { status: "authenticated", error: null as string | null },
  snapshot: {
    agents: [
      { id: "node-a", vlan: 10, mac: "02:00:00:00:00:01" },
      { id: "node-b", vlan: 10, mac: "02:00:00:00:00:02" },
    ],
    vlans: [
      { id: 10, name: "Docentes" },
      { id: 20, name: "Estudiantes" },
    ],
    faultRules: [
      {
        id: "rule-1",
        type: "drop_ack",
        status: "armed",
        source: "node-a",
        destination: "node-b",
        frameType: "DATA",
      },
    ],
    pausedLinks: [],
    networkConditions: [
      {
        id: "condition-1",
        source: "node-a",
        destination: "node-b",
        latencyMs: 10,
        jitterMs: 1,
        packetLossPercent: 2,
        bitErrorRate: 0,
        active: true,
      },
    ],
  },
}));

vi.mock("@/services/network", () => ({
  useNetwork: () => mocks.snapshot,
}));

vi.mock("@/services/server-admin", () => ({
  serverAdmin: mocks,
  useAdminSession: () => mocks.session,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("authenticated administration controls", () => {
  it("shows verification progress and never marks it authenticated early", () => {
    mocks.session = { status: "verifying", error: null };
    render(<AdminSettings />);

    expect(screen.getByTestId("set-admin-token")).toHaveTextContent(
      "Verificando…",
    );
    expect(screen.getByTestId("admin-token-state")).toHaveAttribute(
      "data-authenticated",
      "false",
    );
    expect(screen.getByTestId("admin-token-state")).toHaveTextContent(
      /verificando la clave/i,
    );
  });

  it("allows the teacher to close an authenticated session", () => {
    mocks.session = { status: "authenticated", error: null };
    render(<AdminSettings />);

    fireEvent.click(screen.getByTestId("clear-admin-token"));

    expect(mocks.logout).toHaveBeenCalledOnce();
  });

  it("assigns a VLAN from the interface", async () => {
    mocks.session = { status: "authenticated", error: null };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<VlanManager />);

    fireEvent.change(screen.getByTestId("vlan-target"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByTestId("assign-vlan"));

    await waitFor(() =>
      expect(mocks.assignVlan).toHaveBeenCalledWith("node-a", 20),
    );
  });

  it("creates and removes fault rules from the interface", async () => {
    mocks.session = { status: "authenticated", error: null };
    render(<FaultAndNetworkControls />);

    fireEvent.click(screen.getByTestId("arm-fault"));
    await waitFor(() =>
      expect(mocks.createFault).toHaveBeenCalledWith({
        fault_type: "drop_ack",
        source_node_id: "node-a",
        destination_node_id: "node-b",
        frame_type: "DATA",
      }),
    );

    fireEvent.click(
      within(screen.getByTestId("fault-rule-1")).getByRole("button", {
        name: /cancelar/i,
      }),
    );
    await waitFor(() =>
      expect(mocks.cancelFault).toHaveBeenCalledWith("rule-1"),
    );
  });

  it("configures and removes network conditions from the interface", async () => {
    mocks.session = { status: "authenticated", error: null };
    render(<FaultAndNetworkControls />);

    fireEvent.change(screen.getByTestId("latency"), {
      target: { value: "25" },
    });
    fireEvent.change(screen.getByTestId("jitter"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByTestId("packet-loss"), {
      target: { value: "4.5" },
    });
    fireEvent.change(screen.getByTestId("ber"), {
      target: { value: "0.01" },
    });
    fireEvent.click(screen.getByTestId("apply-condition"));

    await waitFor(() =>
      expect(mocks.putCondition).toHaveBeenCalledWith({
        condition_id: "ui-node-a-node-b",
        source_node_id: "node-a",
        destination_node_id: "node-b",
        latency_ms: 25,
        jitter_ms: 3,
        packet_loss: 4.5,
        bit_error_rate: 0.01,
      }),
    );

    fireEvent.click(screen.getByTestId("remove-condition-condition-1"));
    await waitFor(() =>
      expect(mocks.deleteCondition).toHaveBeenCalledWith("condition-1"),
    );
  });
});
