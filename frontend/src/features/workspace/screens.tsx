import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  Cable,
  FileText,
  GitBranch,
  Layers,
  MessageSquare,
  Network,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { NetworkChart } from "@/components/charts/network-chart";
import { Badge, Notice, PageHeading, Section } from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { MetricGrid } from "@/features/dashboard/overview";
import {
  translateConnectionState,
  translateEventCategory,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";

export function TopologyScreen() {
  return (
    <>
      <PageHeading
        title="Topología de red"
        description="Topología lógica representada a partir de los datos de demostración."
      />
      <Notice>
        La topología muestra datos de demostración; no descubre ni configura
        equipos físicos reales fuera de NetForge.
      </Notice>
      <Section title="Topología de laboratorio" icon={<Network />}>
        <NetworkTopology large />
      </Section>
    </>
  );
}

export function MetricsScreen() {
  return (
    <>
      <PageHeading
        title="Métricas de rendimiento"
        description="Visualizaciones basadas en el modo demostración para explicar RTT y goodput."
      />
      <Notice>
        Los valores mostrados abajo corresponden a datos de demostración y no a
        mediciones de una sesión real en curso.
      </Notice>
      <MetricGrid />
      <div className="overview-grid">
        <Section title="Goodput de demostración" icon={<Activity />}>
          <NetworkChart metric="throughput" compare />
        </Section>
        <Section title="RTT de demostración (ms)" icon={<Activity />}>
          <NetworkChart metric="rtt" compare />
        </Section>
      </div>
    </>
  );
}

export function PendingScreen({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon: "vlans" | "flows" | "fault" | "settings";
}) {
  const Icon = {
    vlans: Layers,
    flows: GitBranch,
    fault: ShieldAlert,
    settings: Settings,
  }[icon];
  return (
    <>
      <PageHeading title={title} description={description} />
      <section className="section">
        <div className="empty">
          <Icon size={28} />
          <strong className="block text-sm text-foreground">
            Integración de backend pendiente
          </strong>
          <p className="mx-auto mt-2 max-w-md leading-relaxed">
            Esta superficie está reservada hasta conectar el contrato de
            servidor correspondiente.
          </p>
        </div>
      </section>
    </>
  );
}

export function AgentUnavailableNotice({
  error,
  note,
}: {
  error: string;
  note?: string | undefined;
}) {
  return (
    <Notice>
      <div className="flex flex-1 flex-wrap items-center justify-between gap-3">
        <span>
          {error}
          {note ? ` ${note}` : ""} Esta interfaz requiere un servicio local de
          Python (Native Agent).
        </span>
        <Link
          to="/join"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-current px-3 py-1 font-medium text-foreground hover:bg-secondary"
        >
          Unirse al aula desde el navegador
          <ArrowRight size={14} />
        </Link>
      </div>
    </Notice>
  );
}

export function AgentOverview() {
  const data = useNetwork();
  const identity = data.agentIdentity;
  return (
    <>
      <PageHeading
        title="Resumen del Native Agent"
        description="Estado en vivo reportado por el servicio local Python de NetForge."
      />
      {data.connectivity.agentError && (
        <AgentUnavailableNotice
          error={data.connectivity.agentError}
          note="No se muestran datos ficticios del agente."
        />
      )}
      <div className="overview-grid">
        <Section title="Estado de conexión" icon={<Cable />}>
          <div
            className="p-5"
            data-testid="agent-connection-state"
            data-nfp-state={data.connection}
            data-api-state={data.connectivity.agentApi}
          >
            <div className="flex flex-wrap gap-2">
              <Badge
                tone={
                  data.connectivity.agentApi === "connected"
                    ? "success"
                    : "warning"
                }
              >
                Backend {translateConnectionState(data.connectivity.agentApi)}
              </Badge>
              <Badge
                tone={data.connection === "connected" ? "success" : "warning"}
              >
                NFP {translateConnectionState(data.connection)}
              </Badge>
              <Badge
                tone={
                  data.connectivity.agentEvents === "connected"
                    ? "success"
                    : "warning"
                }
              >
                Eventos {translateConnectionState(data.connectivity.agentEvents)}
              </Badge>
            </div>
            <dl className="detail-list">
              <div>
                <dt>API REST del agente</dt>
                <dd>{data.settings.apiUrl}</dd>
              </div>
              <div>
                <dt>WebSocket de eventos</dt>
                <dd>{data.settings.wsUrl}</dd>
              </div>
              <div>
                <dt>Servidor NFP</dt>
                <dd>{identity?.serverUrl ?? data.settings.address}</dd>
              </div>
              <div>
                <dt>Última actualización</dt>
                <dd>{data.updatedAt}</dd>
              </div>
            </dl>
          </div>
        </Section>
        <Section title="Identidad del agente" icon={<Network />}>
          <div className="p-5" data-testid="agent-identity">
            <dl className="detail-list">
              <div>
                <dt>Node ID</dt>
                <dd>{identity?.nodeId ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>Nombre de host</dt>
                <dd>{identity?.hostname ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>MAC virtual</dt>
                <dd>{identity?.virtualMac ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>UUID de sesión</dt>
                <dd>{data.session}</dd>
              </div>
              <div>
                <dt>VLAN lógica</dt>
                <dd>{identity?.vlanId ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>Pares conectados</dt>
                <dd>{identity?.peers ?? "No disponible"}</dd>
              </div>
            </dl>
          </div>
        </Section>
      </div>
      <div className="overview-grid">
        <Section title="Métricas locales" icon={<Activity />}>
          <div className="p-5" data-testid="agent-metrics">
            <dl className="detail-list">
              <div>
                <dt>RTT promedio</dt>
                <dd>
                  {data.metrics.rtt === null
                    ? "No disponible"
                    : `${data.metrics.rtt.toFixed(2)} ms`}
                </dd>
              </div>
              <div>
                <dt>Transmisiones</dt>
                <dd>{data.metrics.agentTransmissions}</dd>
              </div>
              <div>
                <dt>Bytes NFP</dt>
                <dd>{data.metrics.agentNfpBytes}</dd>
              </div>
              <div>
                <dt>Retransmisiones</dt>
                <dd>{data.metrics.retransmissions}</dd>
              </div>
              <div>
                <dt>Errores CRC</dt>
                <dd>{data.metrics.crcErrors}</dd>
              </div>
              <div>
                <dt>Transferencias activas</dt>
                <dd>{data.metrics.activeTransfers}</dd>
              </div>
              <div>
                <dt>Historial de transferencias</dt>
                <dd>{data.transfers.length}</dd>
              </div>
            </dl>
          </div>
        </Section>
        <Section title="Eventos recientes del agente" icon={<Activity />}>
          {data.agentEvents.slice(0, 6).map((event) => (
            <div className="event-row" key={event.id}>
              <div
                className={`event-icon ${event.severity === "error" ? "text-destructive" : event.severity === "warning" ? "text-warning" : "text-primary"}`}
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
          {!data.agentEvents.length && (
            <div className="empty">No hay eventos recientes del agente.</div>
          )}
        </Section>
      </div>
    </>
  );
}

export function AgentMessages() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Mensajes (modo demostración)"
        description="Historial de mensajes de ejemplo en modo demostración."
      />
      <Notice>
        El envío real de mensajes requiere un backend de agente activo o el modo
        Browser Agent en el aula.
      </Notice>
      <Section title="Historial de mensajes demo" icon={<MessageSquare />}>
        <div className="message-history">
          {data.messages.map((message) => (
            <article
              key={message.id}
              className={`message ${message.source === "NODE-A" ? "outgoing" : ""}`}
            >
              <p>{message.text}</p>
              <div className="message-meta">
                <span>
                  {message.source} → {message.destination}
                </span>
                <span>{message.timestamp}</span>
                <span>{translateTransmissionState(message.status)}</span>
              </div>
            </article>
          ))}
        </div>
      </Section>
    </>
  );
}

export function AgentConnection() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Configuración de conexión (modo demo)"
        description="Parámetros visibles únicamente como referencia de demostración."
      />
      <Notice>En modo demo no se inicia una conexión WebSocket real.</Notice>
      <Section title="Configuración del agente" icon={<Settings />}>
        <div className="form-section">
          <div className="form-grid">
            {[
              ["Nombre del agente", data.settings.name],
              ["Dirección del servidor", "No configurado"],
              ["URL de API", "No configurado"],
              ["URL WebSocket", "No configurado"],
              ["Timeout de ACK", `${data.settings.ackTimeout} ms`],
              ["Máximo de reintentos", String(data.settings.maxRetries)],
            ].map(([label, value]) => (
              <label key={label} className="field-label">
                {label}
                <input value={value} readOnly aria-label={label} />
              </label>
            ))}
          </div>
          <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
            La configuración editable y persistente depende del servicio local
            Python Native Agent.
          </p>
        </div>
      </Section>
    </>
  );
}

export function AgentTransferNotice() {
  return (
    <div className="notice">
      <FileText />
      Los registros de transferencia pertenecen al modo demo; no se transmiten
      bytes reales de archivos.
    </div>
  );
}
