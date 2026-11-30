import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowRight, Boxes, Network, Radio } from "lucide-react";
import { DemoBadge } from "@/components/shared/ui";
import { useNetwork } from "@/services/network";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "NetForge | Distributed Network Laboratory" },
      {
        name: "description",
        content: "NetForge distributed computer-network laboratory workspace.",
      },
    ],
  }),
  component: Index,
});

function Index() {
  const data = useNetwork();
  return (
    <main className="launcher">
      <header className="launcher-header">
        <div className="brand">
          <span className="brand-mark">
            <Network size={18} />
          </span>
          <div>
            <div className="brand-name">NetForge</div>
            <div className="brand-caption">Distributed network laboratory</div>
          </div>
        </div>
        <DemoBadge />
      </header>
      <section className="launcher-main" aria-labelledby="netforge-title">
        <div className="launcher-kicker">
          <span className="dot" />
          CMP 4005 · USFQ
        </div>
        <h1 id="netforge-title">Distributed network laboratory workspace</h1>
        <p className="launcher-subtitle">
          Inspect the live Server and local Agent APIs through the existing
          network laboratory workspace.
        </p>
        <div className="workspace-options">
          <Link className="workspace-option" to="/server">
            <div className="workspace-option-top">
              <span className="status-chip text-success">
                <span className="dot" />
                SERVER {data.connectivity.serverApi.toUpperCase()}
              </span>
              <Boxes />
            </div>
            <h2>Server Dashboard</h2>
            <p>
              Inspect registered Agents, VLAN membership, switching metrics, and
              Server events.
            </p>
            <div className="workspace-option-action">
              Open dashboard <ArrowRight size={16} />
            </div>
          </Link>
          <Link className="workspace-option" to="/agent">
            <div className="workspace-option-top">
              <span className="status-chip text-muted-foreground">
                <span className="dot" />
                AGENT {data.connectivity.agentApi.toUpperCase()}
              </span>
              <Radio />
            </div>
            <h2>Agent Workspace</h2>
            <p>
              Inspect local identity, NFP connection, delivery metrics,
              transfers, and Agent events.
            </p>
            <div className="workspace-option-action">
              Open workspace <ArrowRight size={16} />
            </div>
          </Link>
        </div>
      </section>
      <footer className="launcher-footer">
        <span>F09-A · API integration</span>
        <span>
          Real mode reports backend failures without fixture fallback.
        </span>
      </footer>
    </main>
  );
}
