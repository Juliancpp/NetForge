import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { Menu, Network } from "lucide-react";
import { useState } from "react";
import { Badge, DemoBadge } from "@/components/shared/ui";
import { AgentUnavailableNotice } from "@/features/workspace/screens";
import { translateConnectionState } from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import { useAdminToken } from "@/services/server-admin";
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
  const adminAuthenticated = useAdminToken();
  const location = useLocation();
  const section = location.pathname.split("/")[2] ?? "";
  const title = kind === "server" ? serverTitle(section) : agentTitle(section);
  const base = `/${kind}`;
  const kindLabel = kind === "server" ? "Servidor" : "Native Agent";
  const apiState =
    kind === "server"
      ? data.connectivity.serverApi
      : data.connectivity.agentApi;
  return (
    <div className={`workspace ${collapsed ? "collapsed" : ""}`}>
      <aside className="sidebar" aria-label={`Navegación de ${kindLabel}`}>
        <div className="brand">
          <span className="brand-mark">
            <Network size={18} />
          </span>
          <div className="brand-text">
            <div className="brand-name">NetForge</div>
            <div className="brand-caption">Espacio {kindLabel}</div>
          </div>
        </div>
        <div className="nav-label">
          {kind === "server" ? "Laboratorio" : "Herramientas del agente"}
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
                activeOptions={{ exact: true }}
                className={`nav-link ${active ? "active" : ""}`}
                title={item.title}
                aria-current={active ? "page" : undefined}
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
              ? `API Agent: ${translateConnectionState(data.connectivity.agentApi)} · NFP: ${translateConnectionState(data.connection)}`
              : `API Server: ${translateConnectionState(data.connectivity.serverApi)}`}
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
            {kind === "server" && (
              <Link
                to="/server/$section"
                params={{ section: "settings" }}
              >
                <Badge tone={adminAuthenticated ? "success" : "warning"}>
                  {adminAuthenticated ? "Sesión admin activa" : "Iniciar sesión admin"}
                </Badge>
              </Link>
            )}
            <Badge tone={apiState === "connected" ? "success" : "warning"}>
              {translateConnectionState(apiState)}
            </Badge>
          </div>
          <button
            className="rounded-md p-2 text-muted-foreground hover:bg-secondary"
            aria-label="Alternar barra lateral"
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
