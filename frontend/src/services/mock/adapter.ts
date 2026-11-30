import { createMockSnapshot } from "./fixtures";
import type {
  NetworkService,
  NetworkCommand,
  CommandResult,
  NetworkEvent,
} from "@/types/network";
export function createMockService(): NetworkService {
  let snapshot = createMockSnapshot();
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach((fn) => fn());
  const event = (
    category: string,
    message: string,
    severity: NetworkEvent["severity"] = "info",
    source = "NODE-A",
    destination = "NODE-B",
  ) => {
    const time = new Date().toLocaleTimeString("en-GB");
    snapshot = {
      ...snapshot,
      updatedAt: time,
      events: [
        {
          id: `EVT-${Date.now()}`,
          timestamp: time,
          category,
          severity,
          message,
          source,
          destination,
          sequence: snapshot.metrics.frames + 1,
          details: { mode: "demo", source, destination },
        },
        ...snapshot.events,
      ].slice(0, 120),
    };
  };
  return {
    isMock: true,
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    refresh: async () => {
      publish();
    },
    dispatch: async (command: NetworkCommand): Promise<CommandResult> => {
      switch (command.type) {
        case "change-vlan":
          if (!snapshot.vlans.some((v) => v.id === command.vlan))
            return {
              success: false,
              message: "Select an existing logical VLAN.",
            };
          snapshot = {
            ...snapshot,
            agents: snapshot.agents.map((a) =>
              a.id === command.agentId ? { ...a, vlan: command.vlan } : a,
            ),
          };
          event(
            "VLAN_CHANGED",
            `${command.agentId} moved to logical VLAN ${command.vlan}`,
          );
          break;
        case "create-vlan":
          if (
            command.id < 1 ||
            command.id > 4094 ||
            snapshot.vlans.some((v) => v.id === command.id) ||
            !command.name.trim()
          )
            return {
              success: false,
              message: "Use a unique VLAN ID from 1 to 4094 and a name.",
            };
          snapshot = {
            ...snapshot,
            vlans: [
              ...snapshot.vlans,
              { id: command.id, name: command.name.trim(), tone: "cyan" },
            ],
          };
          break;
        case "rename-vlan":
          if (!command.name.trim())
            return { success: false, message: "Enter a VLAN name." };
          snapshot = {
            ...snapshot,
            vlans: snapshot.vlans.map((v) =>
              v.id === command.id ? { ...v, name: command.name.trim() } : v,
            ),
          };
          break;
        case "clear-mac":
          snapshot = { ...snapshot, macTable: [] };
          event(
            "MAC_TABLE_CLEARED",
            "Demo MAC address table cleared",
            "warning",
          );
          break;
        case "conditions":
          snapshot = { ...snapshot, conditions: command.conditions };
          event(
            "CONDITIONS_UPDATED",
            "Demo network conditions updated",
            "warning",
          );
          break;
        case "experiment":
          snapshot = {
            ...snapshot,
            experiments: [
              {
                id: `EXP-${Date.now()}`,
                action: command.action,
                source: command.source,
                destination: command.destination,
                state:
                  command.action === "Restore Link" ? "Completed" : "Armed",
                timestamp: new Date().toLocaleTimeString("en-GB"),
              },
              ...snapshot.experiments,
            ],
          };
          event(
            "EXPERIMENT_ARMED",
            `${command.action} · ${command.source} → ${command.destination}`,
            "warning",
            command.source,
            command.destination,
          );
          break;
        case "connect":
          snapshot = {
            ...snapshot,
            settings: command.settings,
            connection: "connecting",
          };
          publish();
          await new Promise((resolve) => setTimeout(resolve, 650));
          snapshot = { ...snapshot, connection: "connected" };
          event("AGENT_CONNECTED", "Demo agent connection established");
          break;
        case "disconnect":
          snapshot = { ...snapshot, connection: "disconnected" };
          break;
        case "settings":
          snapshot = { ...snapshot, settings: command.settings };
          break;
        case "message": {
          if (snapshot.connection !== "connected")
            return {
              success: false,
              message: "Connect your demo agent first.",
            };
          if (!command.text.trim())
            return { success: false, message: "Enter a message." };
          const id = `MSG-${Date.now()}`;
          snapshot = {
            ...snapshot,
            messages: [
              ...snapshot.messages,
              {
                id,
                source: "NODE-A",
                destination: command.destination,
                text: command.text,
                timestamp: new Date().toLocaleTimeString("en-GB"),
                sequence: snapshot.metrics.frames + 1,
                status: "Awaiting ACK",
                crc: "Pending",
                rtt: null,
              },
            ],
          };
          publish();
          await new Promise((resolve) => setTimeout(resolve, 450));
          const isolated =
            snapshot.agents.find((a) => a.id === command.destination)?.vlan !==
            snapshot.agents.find((a) => a.id === "NODE-A")?.vlan;
          snapshot = {
            ...snapshot,
            messages: snapshot.messages.map((m) =>
              m.id === id
                ? {
                    ...m,
                    status: isolated ? "Failed" : "Delivered",
                    crc: "Valid",
                    rtt: isolated ? null : 12.4,
                  }
                : m,
            ),
          };
          event(
            isolated ? "VLAN_DROP" : "ACK_RECEIVED",
            isolated
              ? "Demo message blocked by logical VLAN isolation"
              : "Demo message delivered",
            isolated ? "warning" : "success",
            "NODE-A",
            command.destination,
          );
          break;
        }
        case "file":
          if (snapshot.connection !== "connected")
            return {
              success: false,
              message: "Connect your demo agent first.",
            };
          snapshot = {
            ...snapshot,
            transfers: [
              {
                id: `TX-${Date.now()}`,
                name: command.name,
                source: "NODE-A",
                destination: command.destination,
                size: `${(command.size / 1024).toFixed(1)} KB`,
                progress: 0,
                duration: "Unavailable",
                throughput: "Unavailable",
                frames: 0,
                chunks: 0,
                acknowledged: 0,
                retransmissions: 0,
                crcErrors: 0,
                status: "Transferring",
                received: false,
                direction: "outgoing",
                rawStatus: "TRANSFERRING",
                totalBytes: command.size,
                confirmedBytes: 0,
                totalChunks: 0,
                completedChunks: 0,
                failureReason: null,
                downloadAvailable: false,
                goodputBytesPerSecond: null,
                nfpBytesPerSecond: null,
              },
              ...snapshot.transfers,
            ],
          };
          event(
            "TRANSFER_QUEUED",
            `${command.name} queued in demo mode — no bytes transmitted`,
          );
          break;
      }
      publish();
      return { success: true, message: "Demo command applied." };
    },
  };
}
