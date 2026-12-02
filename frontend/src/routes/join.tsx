import { createFileRoute } from "@tanstack/react-router";

import { JoinNetwork } from "@/features/classroom/join-network";

export const Route = createFileRoute("/join")({
  head: () => ({ meta: [{ title: "Join NetForge Classroom" }] }),
  component: JoinNetwork,
});
