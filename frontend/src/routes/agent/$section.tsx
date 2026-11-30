import { createFileRoute } from "@tanstack/react-router";
import {
  ConnectionScreen,
  FramesScreen,
  MessagesScreen,
  MetricsScreen,
  TransfersScreen,
} from "@/features/agent-dashboard/screens";
import { PendingScreen } from "@/features/workspace/screens";

export const Route = createFileRoute("/agent/$section")({
  component: AgentSection,
});

function AgentSection() {
  const { section } = Route.useParams();
  switch (section) {
    case "messages":
      return <MessagesScreen />;
    case "transfers":
      return <TransfersScreen />;
    case "frames":
      return <FramesScreen />;
    case "metrics":
      return <MetricsScreen />;
    case "connection":
      return <ConnectionScreen />;
    default:
      return (
        <PendingScreen
          title="Unavailable section"
          description="This route is not part of the current agent workspace."
          icon="settings"
        />
      );
  }
}
