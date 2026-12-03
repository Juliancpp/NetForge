import { createFileRoute } from "@tanstack/react-router";
import {
  AdminSettings,
  FaultAndNetworkControls,
  VlanManager,
} from "@/features/server-dashboard/administration";
import {
  ServerAgents,
  ServerLogs,
  ServerMacTable,
  ServerTraffic,
} from "@/features/server-dashboard/dashboard";
import {
  FlowInspector,
  ServerMetrics,
  ServerTopology,
  ServerTransfers,
} from "@/features/server-dashboard/observability";
import { HistoricalDashboard } from "@/features/server-dashboard/history";
import { ClassroomDashboard } from "@/features/server-dashboard/classroom";
import { CommunicationFlowScreen } from "@/features/server-dashboard/flow-sequence";

export const Route = createFileRoute("/server/$section")({
  component: ServerSection,
});

function ServerSection() {
  const { section } = Route.useParams();
  switch (section) {
    case "classroom":
      return <ClassroomDashboard />;
    case "topology":
      return <ServerTopology />;
    case "flow":
      return <CommunicationFlowScreen />;
    case "agents":
      return <ServerAgents />;
    case "mac-table":
      return <ServerMacTable />;
    case "traffic":
      return <ServerTraffic />;
    case "metrics":
      return <ServerMetrics />;
    case "transfers":
      return <ServerTransfers />;
    case "history":
      return <HistoricalDashboard />;
    case "logs":
      return <ServerLogs />;
    case "vlans":
      return <VlanManager />;
    case "flows":
      return <FlowInspector />;
    case "fault-injection":
      return <FaultAndNetworkControls />;
    case "settings":
      return <AdminSettings />;
    default:
      return <ServerTopology />;
  }
}
