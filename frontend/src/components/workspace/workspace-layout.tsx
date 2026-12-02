import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { Menu, Network } from "lucide-react";
import { useState } from "react";
import { Badge, DemoBadge } from "@/components/shared/ui";
import { AgentUnavailableNotice } from "@/features/workspace/screens";
import { useNetwork } from "@/services/network";
import {
  agentTitle,
  serverTitle,
  serverNavigation,
} from "@/features/navigation";

type NavigationItem = (typeof serverNavigation)[number];

export function WorkspaceLayout({
  kind,
  navigation,
}: {
  kind: "server" | "agent";
  navigation: NavigationItem[];
}) {
  const [collapsed, setCollapsed] = useState(false);
  const data = useNetwork();
  const location = useLocation();
  const section = location.pathname.split("/")[2] ?? "";
  const title = kind === "server" ? serverTitle(section) : agentTitle(section);
  const base = `/${kind}`;
  return (
    <div className={`workspace ${collapsed ? "collapsed" : ""}`}>
      <aside className="sidebar" aria-label={`${kind} navigation`}>
        <div className="brand">
          <span className="brand-mark">
            <Network size={18} />
          </span>
          <div className="brand-text">
            <div className="brand-name">NetForge</div>
            <div className="brand-caption">{kind} workspace</div>
          </div>
        </div>
        <div className="nav-label">
          {kind === "server" ? "Laboratory" : "Agent tools"}
        </div>
        <nav className="nav-list">
          {navigation.map((item) => {
            const href = item.slug ? `${base}/${item.slug}` : base;
            const active = section === item.slug;
            const Icon = item.icon;
            return (
              <Link
                key={item.slug || "overview"}
                to={href}
                className={`nav-link ${active ? "active" : ""}`}
                title={item.title}
              >
                <Icon />
                <span className="nav-text">{item.title}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <DemoBadge />
          <p className="server-info mt-3 text-[10px] leading-relaxed text-muted-foreground">
            {kind === "agent"
              ? `Agent API ${data.connectivity.agentApi} · NFP ${data.connection}`
              : `Server API ${data.connectivity.serverApi}`}
          </p>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="topbar">
          <div className="breadcrumb">
            <Link to="/">NetForge</Link>
            <span>/</span>
            <strong>{title}</strong>
          </div>
          <div className="topbar-extra flex items-center gap-3">
            <Badge
              tone={
                (kind === "server"
                  ? data.connectivity.serverApi
                  : data.connectivity.agentApi) === "connected"
                  ? "success"
                  : "warning"
              }
            >
              {kind === "server"
                ? data.connectivity.serverApi
                : data.connectivity.agentApi}
            </Badge>
          </div>
          <button
            className="rounded-md p-2 text-muted-foreground hover:bg-secondary"
            aria-label="Toggle sidebar"
            onClick={() => setCollapsed((value) => !value)}
          >
            <Menu size={17} />
          </button>
        </header>
        <main className={`page ${kind === "agent" ? "agent-page" : ""}`}>
          {kind === "agent" &&
            data.connectivity.agentError &&
            section !== "" &&
            section !== "connection" && (
              <AgentUnavailableNotice error={data.connectivity.agentError} />
            )}
          <Outlet />
        </main>
      </div>
    </div>
  );
}
