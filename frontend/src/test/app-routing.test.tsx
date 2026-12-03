import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DemoBadge } from "@/components/shared/ui";
import { routeTree } from "@/routeTree.gen";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  const router = () =>
    createRouter({ routeTree, context: { queryClient: new QueryClient() } });

  it("matches the NetForge entry route", () => {
    const matches = router().matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
    expect(matches.at(-1)?.routeId).toBe("/");
  });

  it("matches the Server Overview, Classroom Join, and Agent Workspace routes", () => {
    expect(router().matchRoutes("/server").at(-1)?.routeId).toBe("/server/");
    expect(router().matchRoutes("/agent").at(-1)?.routeId).toBe("/agent/");
    expect(router().matchRoutes("/join").at(-1)?.routeId).toBe("/join");
  });

  it("matches every available workspace section without falling back to not found", () => {
    const paths = [
      "/server/classroom",
      "/server/topology",
      "/server/flow",
      "/server/agents",
      "/server/mac-table",
      "/server/vlans",
      "/server/traffic",
      "/server/flows",
      "/server/fault-injection",
      "/server/metrics",
      "/server/transfers",
      "/server/logs",
      "/server/settings",
      "/agent/messages",
      "/agent/transfers",
      "/agent/frames",
      "/agent/connection",
    ];
    for (const path of paths)
      expect(router().matchRoutes(path).at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("shows the real API indicator by default", () => {
    render(<DemoBadge />);
    expect(screen.getByText("API REAL")).toBeInTheDocument();
  });
});
