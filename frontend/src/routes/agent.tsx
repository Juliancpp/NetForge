import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import { agentNavigation } from "@/features/navigation";
export const Route = createFileRoute("/agent")({ component: AgentLayout });
function AgentLayout() {
  return <WorkspaceLayout kind="agent" navigation={agentNavigation} />;
}
