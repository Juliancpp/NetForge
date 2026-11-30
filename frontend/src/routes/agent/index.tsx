import { createFileRoute } from "@tanstack/react-router";
import { AgentOverview } from "@/features/workspace/screens";
export const Route = createFileRoute("/agent/")({ component: AgentOverview });
