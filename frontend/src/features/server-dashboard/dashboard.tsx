import { useMemo, useState } from "react";
import {
  Download,
  Monitor,
  TableProperties,
  Terminal,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Drawer,
  Empty,
  PageHeading,
  SearchBox,
  Section,
} from "@/components/shared/ui";
import {
  describeEventCategory,
  translateBackendError,
  translateClientType,
  translateEventCategory,
  translateForwardingDecision,
  translateNodeStatus,
  translateSeverity,
} from "@/lib/i18n/es";
import { downloadData, useNetwork } from "@/services/network";
import { serverAdmin } from "@/services/server-admin";

function errorMessage(error: unknown) {
  return error instanceof Error
    ? translateBackendError(error.message)
    : "La operación falló.";
}

function detail(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "—";
}

const COMMUNICATION_EVENT_CATEGORIES = new Set([
  "FRAME_RECEIVED",
  "MAC_LEARNED",
  "FRAME_FLOODED",
  "FRAME_FORWARDED",
  "VLAN_DROP",
  "RETRANSMISSION",
  "ACK_TIMEOUT",
  "CRC_ERROR",
  "FRAME_REJECTED",
  "FILE_TRANSFER_RECEIVING",
  "FILE_CHUNK_RECEIVED",
  "FILE_TRANSFER_PROGRESS",
  "FILE_TRANSFER_COMPLETED",
  "FILE_TRANSFER_FAILED",
]);

export function ServerAgents() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [vlan, setVlan] = useState("all");
  const [status, setStatus] = useState("all");
  const agents = data.agents.filter(
    (agent) =>
      `${agent.id} ${agent.mac} ${agent.sessionId ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (vlan === "all" || String(agent.vlan) === vlan) &&
      (status === "all" || agent.status === status),
  );
  return (
    <>
      <PageHeading
        title="Agentes conectados"
        description="Registro real de nodos conectados al Servidor NetForge. Las entradas MAC aprendidas se gestionan por separado en la tabla del switch lógico NFP."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-agents.json", agents)}
          >
            <Download />
            Exportar
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar nodo, MAC o sesión…"
        />
        <select
          aria-label="Filtrar agentes por VLAN"
          value={vlan}
          onChange={(event) => setVlan(event.target.value)}
        >
          <option value="all">Todas las VLAN</option>
          {data.vlans.map((item) => (
            <option key={item.id} value={item.id}>
              VLAN {item.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar agentes por estado"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="all">Todos los estados</option>
          <option value="online">En línea (online)</option>
          <option value="offline">Desconectado (offline)</option>
        </select>
      </div>
      <Section title="Registro de nodos del Servidor" icon={<Monitor />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>NODE ID</th>
                <th>TIPO DE CLIENTE</th>
                <th>MAC VIRTUAL</th>
                <th>VLAN</th>
                <th>UUID DE SESIÓN</th>
                <th>ESTADO</th>
                <th>CONECTADO</th>
                <th>ÚLTIMO LATIDO</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr
                  key={agent.sessionId ?? agent.id}
                  data-testid={`agent-${agent.id}`}
                >
                  <td>{agent.id}</td>
                  <td>
                    <Badge tone={agent.clientType === "browser" ? "cyan" : "muted"}>
                      {translateClientType(agent.clientType)} (
                      {agent.clientType ?? "desconocido"})
                    </Badge>
                  </td>
                  <td className="mono">{agent.mac}</td>
                  <td>
                    <Badge tone={agent.vlan === 20 ? "violet" : "cyan"}>
                      VLAN {agent.vlan}
                    </Badge>
                  </td>
                  <td className="mono">{agent.sessionId ?? "No disponible"}</td>
                  <td>
                    <Badge
                      tone={agent.status === "online" ? "success" : "muted"}
                    >
                      {translateNodeStatus(agent.status)}
                    </Badge>
                  </td>
                  <td className="mono">
                    t+{agent.connectedMonotonic?.toFixed(3) ?? "—"}s
                  </td>
                  <td className="mono">
                    t+{agent.lastHeartbeatMonotonic?.toFixed(3) ?? "—"}s
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!agents.length && (
          <Empty>No hay nodos en el registro que coincidan con los filtros.</Empty>
        )}
      </Section>
    </>
  );
}

export function ServerMacTable() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clock = Math.max(
    0,
    ...data.agents.map((agent) => agent.lastHeartbeatMonotonic ?? 0),
    ...data.macTable.map((entry) => entry.lastSeenMonotonic ?? 0),
  );
  const recentLearnedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const event of data.serverEvents.slice(0, 12)) {
      if (event.category !== "MAC_LEARNED") continue;
      const mac =
        typeof event.details["mac"] === "string"
          ? event.details["mac"].toUpperCase()
          : typeof event.details["source_mac"] === "string"
            ? event.details["source_mac"].toUpperCase()
            : null;
      const vlan =
        typeof event.details["vlan_id"] === "number"
          ? event.details["vlan_id"]
          : null;
      if (mac && vlan !== null) keys.add(`${vlan}|${mac}`);
    }
    return keys;
  }, [data.serverEvents]);

  const entries = data.macTable.filter((entry) =>
    `${entry.mac} ${entry.agent} ${entry.sessionId ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  async function clear() {
    setBusy(true);
    setError(null);
    try {
      await serverAdmin.clearMacTable();
      setConfirm(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeading
        title="Tabla MAC del switch lógico NFP"
        description="Entradas reales de reenvío aprendidas en memoria por el switch lógico NFP del Servidor. Limpiar esta tabla no desconecta a los agentes ni borra la persistencia SQLite."
        action={
          <Button
            data-testid="clear-mac"
            variant="outline"
            size="sm"
            onClick={() => setConfirm(true)}
            disabled={busy || !data.macTable.length}
          >
            <Trash2 />
            Limpiar tabla MAC
          </Button>
        }
      />
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <div className="edu-grid">
        <div className="edu-card">
          <h3>Aprendizaje MAC (switch lógico NFP)</h3>
          <p>
            Al llegar una trama al switch lógico NFP, se asocia la MAC virtual
            origen con el puerto lógico y VLAN en memoria RAM. No ocurre en el
            switch físico Ethernet o Wi‑Fi.
          </p>
        </div>
        <div className="edu-card">
          <h3>Reenvío (FORWARD) vs Inundación (FLOOD)</h3>
          <p>
            Si la MAC destino figura en la tabla para esa misma VLAN, hace{" "}
            <strong>FORWARD</strong> al puerto aprendido. Si no existe o expiró
            por aging, hace <strong>FLOOD</strong> dentro de la VLAN.
          </p>
        </div>
        <div className="edu-card">
          <h3>Filtrado y Aging (en memoria)</h3>
          <p>
            Nunca reenvía hacia el puerto de entrada ni cruza fronteras VLAN (
            <code>VLAN_DROP</code>). Las entradas caducan en memoria por
            antigüedad sin afectar el historial en disco SQLite.
          </p>
        </div>
      </div>
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar MAC, nodo o sesión…"
        />
        <Badge tone="cyan">{data.macTable.length} entradas aprendidas</Badge>
        {recentLearnedKeys.size > 0 && (
          <Badge tone="success">
            {recentLearnedKeys.size} aprendida(s) recientemente (MAC_LEARNED)
          </Badge>
        )}
      </div>
      <Section
        title="Base de reenvío MAC en memoria (Switch lógico NFP)"
        icon={<TableProperties />}
      >
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>DIRECCIÓN MAC</th>
                <th>VLAN</th>
                <th>PUERTO LÓGICO</th>
                <th>NODO</th>
                <th>SESIÓN</th>
                <th>ÚLTIMA ACTIVIDAD</th>
                <th>ANTIGÜEDAD</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const isRecent = recentLearnedKeys.has(
                  `${entry.vlan}|${entry.mac.toUpperCase()}`,
                );
                return (
                  <tr
                    key={`${entry.vlan}-${entry.mac}`}
                    className={isRecent ? "mac-row-new" : undefined}
                  >
                    <td className="mono text-primary">
                      {entry.mac}
                      {isRecent && (
                        <small className="ml-2 text-success">
                          ● MAC_LEARNED
                        </small>
                      )}
                    </td>
                    <td>
                      <Badge tone={entry.vlan === 20 ? "violet" : "cyan"}>
                        VLAN {entry.vlan}
                      </Badge>
                    </td>
                    <td className="mono">{entry.portId ?? "No disponible"}</td>
                    <td>{entry.agent}</td>
                    <td className="mono">
                      {entry.sessionId ?? "No disponible"}
                    </td>
                    <td className="mono">{entry.lastSeen}</td>
                    <td className="mono">
                      {entry.lastSeenMonotonic === undefined
                        ? "No disponible"
                        : `${Math.max(0, clock - entry.lastSeenMonotonic).toFixed(1)} s`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!entries.length && (
          <Empty>
            No hay entradas MAC aprendidas en memoria. Esto no significa que no
            haya agentes conectados: la tabla se llena al enviar tramas NFP.
          </Empty>
        )}
      </Section>
      {confirm && (
        <Drawer
          title="¿Limpiar entradas MAC aprendidas?"
          onClose={() => setConfirm(false)}
        >
          <p className="my-6 text-sm text-muted-foreground">
            Esta operación autenticada borra únicamente las entradas de reenvío
            en memoria del switch lógico NFP (provocará FLOOD en la próxima
            trama hasta volver a aprender).
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-3">
            <Button
              data-testid="confirm-clear-mac"
              variant="destructive"
              disabled={busy}
              onClick={() => void clear()}
            >
              {busy ? "Limpiando…" : "Limpiar entradas"}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancelar
            </Button>
          </div>
        </Drawer>
      )}
    </>
  );
}

export function ServerTraffic() {
  const data = useNetwork();
  const [eventType, setEventType] = useState("all");
  const [vlan, setVlan] = useState("all");
  const [agent, setAgent] = useState("all");
  const [frameType, setFrameType] = useState("all");
  const [sequence, setSequence] = useState("");
  const events = data.serverEvents.filter((event) => {
    const eventVlan = detail(event.details["vlan_id"]);
    const eventFrame = detail(event.details["frame_type"]);
    const eventSequence = detail(event.details["sequence_number"]);
    return (
      (eventType === "all" || event.category === eventType) &&
      (vlan === "all" || eventVlan === vlan) &&
      (agent === "all" ||
        event.source === agent ||
        detail(event.details["destination_node_id"]) === agent) &&
      (frameType === "all" || eventFrame === frameType) &&
      (!sequence || eventSequence === sequence)
    );
  });
  return (
    <>
      <PageHeading
        title="Monitor de tráfico del Servidor"
        description="Observaciones reales de conmutación en el Servidor NFP. Que el Servidor reenvíe una trama no garantiza por sí solo su recepción en el destino remoto."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-server-events.json", events)}
          >
            <Download />
            Exportar
          </Button>
        }
      />
      <div className="toolbar">
        <select
          aria-label="Filtrar por tipo de evento"
          value={eventType}
          onChange={(event) => setEventType(event.target.value)}
        >
          <option value="all">Todos los eventos</option>
          {[...new Set(data.serverEvents.map((event) => event.category))].map(
            (category) => (
              <option key={category} value={category}>
                {translateEventCategory(category)} ({category})
              </option>
            ),
          )}
        </select>
        <select
          aria-label="Filtrar tráfico por VLAN"
          value={vlan}
          onChange={(event) => setVlan(event.target.value)}
        >
          <option value="all">Todas las VLAN</option>
          {data.vlans.map((item) => (
            <option key={item.id} value={item.id}>
              VLAN {item.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar tráfico por agente"
          value={agent}
          onChange={(event) => setAgent(event.target.value)}
        >
          <option value="all">Todos los agentes</option>
          {data.agents.map((item) => (
            <option key={item.id}>{item.id}</option>
          ))}
        </select>
        <select
          aria-label="Filtrar tráfico por tipo de trama"
          value={frameType}
          onChange={(event) => setFrameType(event.target.value)}
        >
          <option value="all">Todos los tipos</option>
          {["DATA", "ACK", "FILE_START", "FILE_CHUNK", "FILE_END"].map(
            (item) => (
              <option key={item}>{item}</option>
            ),
          )}
        </select>
        <input
          className="mono"
          aria-label="Filtrar por número de secuencia"
          placeholder="Secuencia"
          value={sequence}
          onChange={(event) => setSequence(event.target.value)}
        />
      </div>
      <Section title={`${events.length} eventos del Servidor`}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>TIEMPO</th>
                <th>EVENTO</th>
                <th>NODO</th>
                <th>MAC ORIGEN</th>
                <th>MAC DESTINO</th>
                <th>VLAN</th>
                <th>SEC</th>
                <th>TRAMA</th>
                <th>DECISIÓN / MOTIVO</th>
                <th>REGLA</th>
                <th>SESIÓN</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id}>
                  <td className="mono">{event.timestamp}</td>
                  <td>
                    {translateEventCategory(event.category)} (
                    <span className="mono">{event.category}</span>)
                  </td>
                  <td>{event.source}</td>
                  <td className="mono">
                    {detail(event.details["source_mac"])}
                  </td>
                  <td className="mono">
                    {detail(event.details["destination_mac"])}
                  </td>
                  <td>{detail(event.details["vlan_id"])}</td>
                  <td>{detail(event.details["sequence_number"])}</td>
                  <td>{detail(event.details["frame_type"])}</td>
                  <td>
                    {translateForwardingDecision(
                      detail(
                        event.details["decision"] ?? event.details["reason"],
                      ),
                    )}
                  </td>
                  <td className="mono">{detail(event.details["rule_id"])}</td>
                  <td className="mono">
                    {detail(event.details["origin_session_id"])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!events.length && (
          <Empty>No hay eventos reales que coincidan con los filtros.</Empty>
        )}
      </Section>
    </>
  );
}

export function ServerLogs() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [eventView, setEventView] = useState<"communication" | "all">(
    "communication",
  );
  const [category, setCategory] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [nodeFilter, setNodeFilter] = useState("all");
  const [vlanFilter, setVlanFilter] = useState("all");
  const [sessionFilter, setSessionFilter] = useState("all");

  const nodeOptions = useMemo(
    () =>
      [...new Set(data.serverEvents.map((event) => event.source))].sort(),
    [data.serverEvents],
  );
  const vlanOptions = useMemo(
    () =>
      [
        ...new Set(
          data.serverEvents
            .map((event) => event.details["vlan_id"])
            .filter((v): v is number => typeof v === "number"),
        ),
      ].sort((a, b) => a - b),
    [data.serverEvents],
  );
  const sessionOptions = useMemo(
    () =>
      [
        ...new Set(
          data.serverEvents
            .map((event) => event.details["origin_session_id"])
            .filter((s): s is string => typeof s === "string" && s.length > 0),
        ),
      ].sort(),
    [data.serverEvents],
  );

  const events = useMemo(
    () =>
      data.serverEvents.filter((event) => {
        const evVlan = event.details["vlan_id"];
        const evSession = event.details["origin_session_id"];
        return (
          (eventView === "all" ||
            COMMUNICATION_EVENT_CATEGORIES.has(event.category) ||
            event.severity === "error" ||
            event.severity === "warning") &&
          (category === "all" || event.category === category) &&
          (severityFilter === "all" || event.severity === severityFilter) &&
          (nodeFilter === "all" || event.source === nodeFilter) &&
          (vlanFilter === "all" || String(evVlan ?? "") === vlanFilter) &&
          (sessionFilter === "all" ||
            String(evSession ?? "") === sessionFilter) &&
          `${event.category} ${translateEventCategory(event.category)} ${event.message} ${event.source}`
            .toLowerCase()
            .includes(query.toLowerCase())
        );
      }),
    [
      category,
      data.serverEvents,
      eventView,
      nodeFilter,
      query,
      sessionFilter,
      severityFilter,
      vlanFilter,
    ],
  );
  return (
    <>
      <PageHeading
        title="Registro educativo de eventos"
        description="Eventos reales retenidos en el historial en memoria del Servidor, traducidos y explicados con acceso al JSON técnico original."
      />
      <div className="toolbar">
        <select
          aria-label="Vista del registro"
          value={eventView}
          onChange={(event) =>
            setEventView(event.target.value as "communication" | "all")
          }
        >
          <option value="communication">Eventos de comunicación</option>
          <option value="all">Todos los eventos</option>
        </select>
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar eventos, mensajes o nodos…"
        />
        <select
          aria-label="Filtrar por categoría"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="all">Todas las categorías</option>
          {[...new Set(data.serverEvents.map((event) => event.category))].map(
            (item) => (
              <option key={item} value={item}>
                {translateEventCategory(item)} ({item})
              </option>
            ),
          )}
        </select>
        <select
          aria-label="Filtrar por gravedad"
          value={severityFilter}
          onChange={(event) => setSeverityFilter(event.target.value)}
        >
          <option value="all">Todas las gravedades</option>
          {(["info", "success", "warning", "error"] as const).map((sev) => (
            <option key={sev} value={sev}>
              {translateSeverity(sev)}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por nodo"
          value={nodeFilter}
          onChange={(event) => setNodeFilter(event.target.value)}
        >
          <option value="all">Todos los nodos</option>
          {nodeOptions.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por VLAN"
          value={vlanFilter}
          onChange={(event) => setVlanFilter(event.target.value)}
        >
          <option value="all">Todas las VLAN</option>
          {vlanOptions.map((item) => (
            <option key={item} value={String(item)}>
              VLAN {item}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por sesión"
          value={sessionFilter}
          onChange={(event) => setSessionFilter(event.target.value)}
        >
          <option value="all">Todas las sesiones</option>
          {sessionOptions.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>
      <Section
        title="Consola de eventos del Servidor"
        icon={<Terminal />}
        action={
          <span className="section-note">{events.length} eventos reales</span>
        }
      >
        {events.map((event) => (
          <details key={event.id} className="border-b border-border px-4 py-3">
            <summary className="cursor-pointer text-xs">
              <span className="mono mr-2 text-muted-foreground">
                {event.timestamp}
              </span>
              <Badge
                tone={
                  event.severity === "error"
                    ? "error"
                    : event.severity === "warning"
                      ? "warning"
                      : event.severity === "success"
                        ? "success"
                        : "cyan"
                }
              >
                {translateEventCategory(event.category)} ({event.category})
              </Badge>
              <span className="ml-3 text-foreground">
                {describeEventCategory(event.category)}
              </span>
              <span className="mt-1 block text-[11px] text-muted-foreground">
                Mensaje técnico original: {event.message}
              </span>
            </summary>
            <pre className="hex-view mt-3">
              {JSON.stringify(event.details, null, 2)}
            </pre>
          </details>
        ))}
        {!events.length && (
          <Empty>No hay eventos reales que coincidan con estos filtros.</Empty>
        )}
      </Section>
    </>
  );
}
