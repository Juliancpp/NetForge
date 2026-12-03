import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CircleX,
  Download,
  GitBranch,
  Layers,
  Monitor,
  Network,
  Radio,
  RefreshCw,
  ShieldAlert,
  TableProperties,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { NetworkChart } from "@/components/charts/network-chart";
import { AgentDetails } from "@/components/networking/inspectors";
import { Badge, Empty, PageHeading, Section } from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { Button } from "@/components/ui/button";
import {
  translateConnectionState,
  translateEventCategory,
  translateNodeStatus,
} from "@/lib/i18n/es";
import { downloadData, useNetwork } from "@/services/network";
import type { Agent, NetworkMetrics } from "@/types/network";

const metricDefinitions: {
  key: keyof Omit<NetworkMetrics, "history">;
  label: string;
  icon: typeof Monitor;
  note: string;
  tone: string;
}[] = [
  {
    key: "onlineNodes",
    label: "Nodos en línea",
    icon: Monitor,
    note: "Nodos confirmados por latido (heartbeat)",
    tone: "text-success",
  },
  {
    key: "connectedAgents",
    label: "Agentes conectados",
    icon: Radio,
    note: "Sesiones WebSocket registradas",
    tone: "text-success",
  },
  {
    key: "vlanMembers",
    label: "Miembros VLAN",
    icon: Layers,
    note: "Asignaciones lógicas activas",
    tone: "text-primary",
  },
  {
    key: "learnedMacs",
    label: "MAC aprendidas",
    icon: TableProperties,
    note: "Entradas activas en tabla MAC",
    tone: "text-primary",
  },
  {
    key: "frames",
    label: "Tramas NFP",
    icon: Activity,
    note: "Validadas por el Servidor",
    tone: "text-primary",
  },
  {
    key: "forwarded",
    label: "Reenvíos (FORWARD)",
    icon: GitBranch,
    note: "Copias unicast a MAC conocida",
    tone: "text-success",
  },
  {
    key: "flooded",
    label: "Inundaciones (FLOOD)",
    icon: RefreshCw,
    note: "Destinos desconocidos en la VLAN",
    tone: "text-warning",
  },
  {
    key: "faultDrops",
    label: "Descartes por fallo",
    icon: CircleX,
    note: "Bloqueos VLAN o fallos inyectados",
    tone: "text-warning",
  },
  {
    key: "schedulerQueueDepth",
    label: "Cola del planificador",
    icon: ShieldAlert,
    note: "Entregas programadas pendientes",
    tone: "text-primary",
  },
];

export function MetricGrid() {
  const { metrics } = useNetwork();
  return (
    <div className="metric-grid">
      {metricDefinitions.map((metric) => {
        const value = metrics[metric.key];
        return (
          <div className="metric" key={metric.key}>
            <div className="metric-label">
              {metric.label}
              <metric.icon />
            </div>
            <div className="metric-value">
              {value === null ? (
                <span className="text-sm text-muted-foreground">
                  No disponible
                </span>
              ) : (
                value.toLocaleString("es-EC", { maximumFractionDigits: 2 })
              )}
            </div>
            <div className={`metric-note ${metric.tone}`}>
              <span className="dot" />
              <span className="text-muted-foreground">{metric.note}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Overview() {
  const data = useNetwork();
  const [selected, setSelected] = useState<Agent | null>(null);
  const [interval, setInterval] = useState("30m");
  const api = data.connectivity.serverApi;
  return (
    <>
      <PageHeading
        title="Resumen del Servidor"
        description="Vista en tiempo real del laboratorio distribuido de redes y el switch lógico NFP."
        action={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                downloadData("netforge-server-snapshot.json", data)
              }
            >
              <Download />
              Exportar estado
            </Button>
            <select
              aria-label="Intervalo de resumen"
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
            >
              <option value="30m">Últimos 30 minutos</option>
              <option value="15m">Últimos 15 minutos</option>
              <option value="5m">Últimos 5 minutos</option>
            </select>
          </div>
        }
      />
      <div
        className="statusbar"
        data-testid="server-api-state"
        data-api-state={api}
      >
        <span
          className={`flex items-center gap-2 ${api === "connected" ? "text-success" : "text-warning"}`}
        >
          <span className="dot" />
          API del Servidor: {translateConnectionState(api)}
        </span>
        <span>
          Actualizado <span className="mono ml-2">{data.updatedAt}</span>
        </span>
        <span>
          NFP <span className="mono ml-2">v{data.version}</span>
        </span>
        <span className="ml-auto flex items-center gap-1 text-primary">
          <Radio size={12} />
          Sondeo REST en vivo
        </span>
      </div>
      {data.connectivity.serverError && (
        <div className="notice" role="alert">
          {data.connectivity.serverError} No se muestran datos ficticios de red.
        </div>
      )}
      <MetricGrid />
      <div className="overview-grid">
        <Section
          title="Topología de red"
          icon={<Network />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "topology" }}>
                Abrir topología
                <ArrowUpRight />
              </Link>
            </Button>
          }
        >
          <NetworkTopology onSelect={setSelected} />
        </Section>
        <Section
          title="Actividad NFP"
          icon={<Activity />}
          action={<span className="section-note">Muestras acumuladas reales</span>}
        >
          <div className="chart-summary">
            <div>
              <label>TRAMAS VALIDADAS</label>
              <strong className="text-primary">
                {data.metrics.frames.toLocaleString("es-EC")}
              </strong>
            </div>
            <div>
              <label>DECISIONES FORWARD</label>
              <strong>{data.metrics.forwarded.toLocaleString("es-EC")}</strong>
            </div>
          </div>
          <NetworkChart metric="fps" interval={interval} />
          <div className="legend">
            <span className="text-primary">
              <span className="dot" /> Tasa de tramas medida por deltas reales de
              contadores
            </span>
            <span className="ml-auto">Ventana de {interval}</span>
          </div>
        </Section>
      </div>
      <div className="overview-bottom">
        <Section
          title="Agentes conectados"
          icon={<Monitor />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "agents" }}>
                Ver todos
                <ArrowRight />
              </Link>
            </Button>
          }
        >
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>NODO</th>
                  <th>MAC VIRTUAL</th>
                  <th>VLAN</th>
                  <th>ESTADO</th>
                  <th>LATIDO</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((agent) => (
                  <tr
                    key={agent.id}
                    className="selectable"
                    onClick={() => setSelected(agent)}
                  >
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelected(agent)}
                      >
                        <span className="node-avatar">
                          <Monitor size={12} />
                        </span>
                        <span className="mono">{agent.id}</span>
                      </Button>
                    </td>
                    <td className="mono text-muted-foreground">{agent.mac}</td>
                    <td>
                      <Badge tone={agent.vlan === 20 ? "violet" : "cyan"}>
                        VLAN {agent.vlan}
                      </Badge>
                    </td>
                    <td>
                      <Badge
                        tone={agent.status === "online" ? "success" : "muted"}
                      >
                        {translateNodeStatus(agent.status)}
                      </Badge>
                    </td>
                    <td className="mono text-muted-foreground">
                      {agent.heartbeat}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.agents.length === 0 && (
            <Empty>
              {api === "connected"
                ? "No hay agentes conectados."
                : "Datos del Servidor no disponibles."}
            </Empty>
          )}
          <div
            className="legend"
            data-testid="connected-agent-count"
            data-agent-count={data.agents.length}
          >
            <CheckCircle2 size={11} className="text-success" />
            {data.agents.length} agentes registrados
          </div>
        </Section>
        <Section
          title="Eventos recientes"
          icon={<Terminal />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "logs" }}>
                Ver registro
                <ArrowRight />
              </Link>
            </Button>
          }
        >
          {data.serverEvents.slice(0, 4).map((event) => (
            <div className="event-row" key={event.id}>
              <div
                className={`event-icon ${event.severity === "success" ? "text-success" : event.severity === "warning" ? "text-warning" : "text-primary"}`}
              >
                <span className="dot" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2">
                  <span className="mono text-[9px]">
                    {translateEventCategory(event.category)} ({event.category})
                  </span>
                  <time>{event.timestamp}</time>
                </div>
                <p>{event.message}</p>
              </div>
            </div>
          ))}
          {!data.serverEvents.length && (
            <Empty>No hay eventos del Servidor disponibles.</Empty>
          )}
        </Section>
      </div>
      {selected && (
        <AgentDetails agent={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}
