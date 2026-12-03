import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowRight, Boxes, Network, Radio, School } from "lucide-react";
import { DemoBadge } from "@/components/shared/ui";
import { translateConnectionState } from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "NetForge | Laboratorio Distribuido de Redes" },
      {
        name: "description",
        content:
          "Laboratorio educativo NetForge para demostrar tramas NFP, switching MAC, VLAN, CRC32 y ARQ en clase.",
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
            <div className="brand-caption">
              Laboratorio distribuido de redes
            </div>
          </div>
        </div>
        <DemoBadge />
      </header>
      <section className="launcher-main" aria-labelledby="netforge-title">
        <div className="launcher-kicker">
          <span className="dot" />
          CMP 4005 · USFQ · Edición Educativa
        </div>
        <h1 id="netforge-title">
          Laboratorio interactivo de redes y protocolo NFP
        </h1>
        <p className="launcher-subtitle">
          Únete al aula desde tu navegador con WebSocket, abre el panel del
          Servidor NFP o conecta una estación con el servicio local en Python.
        </p>
        <div className="workspace-options">
          <Link className="workspace-option" to="/join">
            <div className="workspace-option-top">
              <span className="status-chip text-primary">
                <span className="dot" />
                BROWSER AGENT · SIN PYTHON
              </span>
              <School />
            </div>
            <h2>Unirse al aula</h2>
            <p>
              Participa directamente desde tu navegador web mediante WebSocket y
              un Browser Agent NFP real. No requiere instalar Python localmente.
            </p>
            <div className="workspace-option-action">
              Unirse al aula <ArrowRight size={16} />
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
                SERVIDOR{" "}
                {translateConnectionState(
                  data.connectivity.serverApi,
                ).toUpperCase()}
              </span>
              <Boxes />
            </div>
            <h2>Panel del Servidor</h2>
            <p>
              Gestiona el acceso al aula con código QR, observa el switch lógico
              NFP, la tabla MAC, las VLAN, el flujo de tramas y la telemetría.
            </p>
            <div className="workspace-option-action">
              Abrir panel del Servidor <ArrowRight size={16} />
            </div>
          </Link>
          <Link className="workspace-option" to="/agent">
            <div className="workspace-option-top">
              <span className="status-chip text-muted-foreground">
                <span className="dot" />
                PYTHON LOCAL · AGENTE{" "}
                {translateConnectionState(
                  data.connectivity.agentApi,
                ).toUpperCase()}
              </span>
              <Radio />
            </div>
            <h2>Native Agent (servicio Python local)</h2>
            <p>
              Requiere un servicio Python Native Agent ejecutándose en este
              equipo. Inspecciona la identidad local, la conexión NFP, tramas en
              hexadecimal y transferencias de archivos.
            </p>
            <div className="workspace-option-action">
              Abrir espacio Native <ArrowRight size={16} />
            </div>
          </Link>
        </div>
      </section>
      <footer className="launcher-footer">
        <span>NetForge · Laboratorio Educativo NFP, Switching, VLAN y ARQ</span>
        <span>
          En modo real se reportan fallos del backend sin sustituirlos con
          datos ficticios.
        </span>
      </footer>
    </main>
  );
}
