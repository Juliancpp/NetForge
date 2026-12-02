import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowRight, Boxes, Network, Radio, School } from "lucide-react";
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
          Join the Classroom directly in your browser, open the Server Classroom
          dashboard, or connect to a local Python Native Agent service.
        </p>
        <div className="workspace-options">
          <Link className="workspace-option" to="/join">
            <div className="workspace-option-top">
              <span className="status-chip text-primary">
                <span className="dot" />
                BROWSER AGENT · NO PYTHON
              </span>
              <School />
            </div>
            <h2>Join Classroom</h2>
            <p>
              Participate in a Classroom session directly from this browser
              using a real NFP Browser Agent. No local Python service is
              required.
            </p>
            <div className="workspace-option-action">
              Join Classroom <ArrowRight size={16} />
            </div>
          </Link>
          <Link
            className="workspace-option"
            to="/server/$section"
            params={{ section: "classroom" }}
          >
            <div className="workspace-option-top">
              <span
                className={`status-chip ${
                  data.connectivity.serverApi === "connected"
                    ? "text-success"
                    : "text-warning"
                }`}
              >
                <span className="dot" />
                SERVER {data.connectivity.serverApi.toUpperCase()}
              </span>
              <Boxes />
            </div>
            <h2>Server Dashboard</h2>
            <p>
              Manage Classroom join access and QR code, registered Agents, VLAN
              membership, switching metrics, and Server events.
            </p>
            <div className="workspace-option-action">
              Open dashboard <ArrowRight size={16} />
            </div>
          </Link>
          <Link className="workspace-option" to="/agent">
            <div className="workspace-option-top">
              <span className="status-chip text-muted-foreground">
                <span className="dot" />
                LOCAL PYTHON · AGENT {data.connectivity.agentApi.toUpperCase()}
              </span>
              <Radio />
            </div>
            <h2>Native Agent</h2>
            <p>
              Requires a local Python Agent service running on this machine.
              Inspect local identity, NFP connection, file transfers, and Agent
              metrics.
            </p>
            <div className="workspace-option-action">
              Open workspace <ArrowRight size={16} />
            </div>
          </Link>
        </div>
      </section>
      <footer className="launcher-footer">
        <span>F09-A · Classroom &amp; Native Laboratory</span>
        <span>
          Real mode reports backend failures without fixture fallback.
        </span>
      </footer>
    </main>
  );
}
