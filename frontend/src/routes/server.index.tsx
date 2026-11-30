import { createFileRoute } from "@tanstack/react-router";
import { Overview } from "@/features/dashboard/overview";
export const Route = createFileRoute("/server/")({ component: Overview });
