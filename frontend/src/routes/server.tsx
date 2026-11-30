import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import { serverNavigation } from "@/features/navigation";
export const Route = createFileRoute("/server")({ component: ServerLayout });
function ServerLayout() {
  return <WorkspaceLayout kind="server" navigation={serverNavigation} />;
}
