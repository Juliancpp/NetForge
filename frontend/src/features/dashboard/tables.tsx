import { useState } from "react";
import {
  ArrowUpDown,
  Download,
  Files,
  FilterX,
  Monitor,
  Pause,
  Play,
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
  Progress,
  SearchBox,
  Section,
  command,
} from "@/components/shared/ui";
import {
  describeEventCategory,
  translateEventCategory,
  translateForwardingDecision,
  translateNodeStatus,
  translateSeverity,
  translateTransferStatus,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { downloadData, useNetwork } from "@/services/network";
import {
  AgentDetails,
  FrameDetails,
  TransferDetails,
} from "@/components/networking/inspectors";
import type { Agent, FileTransfer, NetworkFrame } from "@/types/network";

export function Agents() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"id" | "hostname" | "ip" | "vlan">("id");
  const [desc, setDesc] = useState(false);
  const [selected, setSelected] = useState<Agent | null>(null);
  const agents = data.agents
    .filter((a) =>
      `${a.id} ${a.hostname} ${a.ip} ${a.mac}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort(
      (a, b) =>
        String(a[sort]).localeCompare(String(b[sort]), undefined, {
          numeric: true,
        }) * (desc ? -1 : 1),
    );
  return (
    <>
      <PageHeading
        title="Agentes conectados"
        description="Inspecciona los nodos participantes y administra su asignación lógica en VLAN."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-agents.json", data.agents)}
          >
            <Download />
            Exportar agentes
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar nodos, hosts o direcciones…"
        />
        <select
          aria-label="Ordenar agentes por"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="id">Node ID</option>
          <option value="hostname">Nombre de host</option>
          <option value="ip">Dirección IP</option>
          <option value="vlan">VLAN</option>
        </select>
        <Button
          variant="outline"
          size="icon"
          aria-label="Invertir orden"
          title="Invertir orden"
          onClick={() => setDesc(!desc)}
        >
          <ArrowUpDown />
        </Button>
        <span className="ml-auto text-xs text-muted-foreground">
          {agents.length} agentes
        </span>
      </div>
      <Section title="Directorio de agentes" icon={<Monitor />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {[
                  "NODE ID",
                  "HOST",
                  "DIRECCIÓN IP",
                  "MAC VIRTUAL",
                  "VLAN",
                  "ESTADO",
                  "ÚLTIMO LATIDO",
                  "DURACIÓN",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr
                  key={a.id}
                  className="selectable"
                  onClick={() => setSelected(a)}
                >
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSelected(a)}
                    >
                      <Monitor size={13} />
                      {a.id}
                    </Button>
                  </td>
                  <td>{a.hostname}</td>
                  <td className="mono">{a.ip}</td>
                  <td className="mono text-muted-foreground">{a.mac}</td>
                  <td>
                    <Badge tone={a.vlan === 20 ? "violet" : "cyan"}>
                      VLAN {a.vlan}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={a.status === "online" ? "success" : "muted"}>
                      {translateNodeStatus(a.status)}
                    </Badge>
                  </td>
                  <td className="mono">{a.heartbeat}</td>
                  <td className="mono">{a.duration}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!agents.length && (
          <Empty>Ningún agente coincide con tu búsqueda.</Empty>
        )}
      </Section>
      {selected && (
        <AgentDetails agent={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}

export function MacTable() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(false);
  const entries = data.macTable.filter((e) =>
    `${e.mac} ${e.agent}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="Tabla MAC del switch lógico NFP"
        description="Entradas de MAC virtual y puertos lógicos aprendidos dinámicamente por el motor NFP."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => setConfirm(true)}
            disabled={!data.macTable.length}
          >
            <Trash2 />
            Limpiar tabla MAC
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar MAC o agente…"
        />
        <Badge tone="cyan">{data.macTable.length} destinos aprendidos</Badge>
      </div>
      <Section title="Base de reenvío MAC (en memoria)" icon={<TableProperties />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {[
                  "DIRECCIÓN MAC",
                  "PUERTO LÓGICO / AGENTE",
                  "VLAN",
                  "ÚLTIMA ACTIVIDAD",
                  "ANTIGÜEDAD",
                  "ESTADO DE ENTRADA",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.mac}>
                  <td className="mono text-primary">{e.mac}</td>
                  <td className="mono">{e.agent}</td>
                  <td>
                    <Badge tone={e.vlan === 20 ? "violet" : "cyan"}>
                      VLAN {e.vlan}
                    </Badge>
                  </td>
                  <td className="mono">{e.lastSeen}</td>
                  <td className="mono">{e.age}</td>
                  <td>
                    <Badge tone="success">Aprendida</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!entries.length && (
          <Empty>
            No hay entradas MAC aprendidas. Los destinos desconocidos generan
            inundación (FLOOD) dentro de la VLAN en el switch lógico NFP.
          </Empty>
        )}
        <div className="legend">
          <Badge tone="success">Aprendida → Reenviar (FORWARD)</Badge>
          <Badge tone="warning">Desconocida → Inundar (FLOOD)</Badge>
          <span>
            Corresponde al switch lógico NFP en memoria RAM, no al switch físico
            Ethernet.
          </span>
        </div>
      </Section>
      {confirm && (
        <Drawer
          title="¿Limpiar tabla de direcciones MAC?"
          onClose={() => setConfirm(false)}
        >
          <p className="my-6 text-sm leading-relaxed text-muted-foreground">
            Esta acción limpia las entradas aprendidas en el switch lógico NFP
            de demostración. No modifica ningún switch físico externo.
          </p>
          <div className="flex gap-3">
            <Button
              variant="destructive"
              onClick={async () => {
                await command({ type: "clear-mac" });
                setConfirm(false);
              }}
            >
              Limpiar tabla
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

export function Traffic({ agentMode = false }: { agentMode?: boolean }) {
  const data = useNetwork();
  const [frame, setFrame] = useState<NetworkFrame | null>(null);
  const [agent, setAgent] = useState("all");
  const [vlan, setVlan] = useState("all");
  const [type, setType] = useState("all");
  const [crc, setCrc] = useState("all");
  const [decision, setDecision] = useState("all");
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<NetworkFrame[]>([]);
  const [scroll, setScroll] = useState(true);
  const source = paused ? frozen : data.frames;
  const frames = source.filter(
    (f) =>
      (agent === "all" || f.source === agent || f.destination === agent) &&
      (vlan === "all" || String(f.vlan) === vlan) &&
      (type === "all" || f.type === type) &&
      (crc === "all" || f.crc === crc) &&
      (decision === "all" || f.decision === decision),
  );
  return (
    <>
      <PageHeading
        title={agentMode ? "Inspector de tramas" : "Monitor de tráfico"}
        description="Capturas de tramas NFP, decisiones de conmutación y diagnóstico de entrega."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-frame-capture.json", frames)}
          >
            <Download />
            Exportar captura
          </Button>
        }
      />
      <div className="toolbar">
        <select
          aria-label="Filtrar por agente"
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
        >
          <option value="all">Todos los agentes</option>
          {data.agents.map((a) => (
            <option key={a.id}>{a.id}</option>
          ))}
        </select>
        <select
          aria-label="Filtrar por VLAN"
          value={vlan}
          onChange={(e) => setVlan(e.target.value)}
        >
          <option value="all">Todas las VLAN</option>
          {data.vlans.map((v) => (
            <option key={v.id} value={v.id}>
              VLAN {v.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por tipo de trama"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="all">Todos los tipos</option>
          <option>DATA</option>
          <option>ACK</option>
          <option>CONTROL</option>
        </select>
        <select
          aria-label="Filtrar por estado CRC"
          value={crc}
          onChange={(e) => setCrc(e.target.value)}
        >
          <option value="all">Todos los CRC</option>
          <option value="Valid">Válido</option>
          <option value="Error">Error CRC</option>
        </select>
        <select
          aria-label="Filtrar por decisión"
          value={decision}
          onChange={(e) => setDecision(e.target.value)}
        >
          <option value="all">Todas las decisiones</option>
          <option value="FORWARD">Reenviar (FORWARD)</option>
          <option value="FLOOD">Inundar (FLOOD)</option>
          <option value="VLAN_DROP">Descarte VLAN (VLAN_DROP)</option>
        </select>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Limpiar filtros"
          title="Limpiar filtros"
          onClick={() => {
            setAgent("all");
            setVlan("all");
            setType("all");
            setCrc("all");
            setDecision("all");
          }}
        >
          <FilterX />
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!paused) setFrozen(data.frames);
            setPaused(!paused);
          }}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? "Reanudar vista" : "Pausar vista"}
        </Button>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={scroll}
            onChange={(e) => setScroll(e.target.checked)}
          />
          Desplazamiento automático
        </label>
      </div>
      {paused && (
        <div className="notice">
          Vista pausada. El tráfico real en la red continúa sin detenerse.
        </div>
      )}
      <Section
        title={`${frames.length} tramas en captura`}
        action={
          <Badge tone={paused ? "warning" : "cyan"}>
            {paused ? "Vista pausada" : "Captura de laboratorio"}
          </Badge>
        }
      >
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {[
                  "MARCA TEMPORAL",
                  "ID TRAMA",
                  "ORIGEN",
                  "DESTINO",
                  "MAC ORIGEN",
                  "MAC DESTINO",
                  "VLAN",
                  "TIPO",
                  "SEC",
                  "LONG.",
                  "CRC",
                  "DECISIÓN",
                  "ENTREGA",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {frames.map((f) => (
                <tr
                  key={f.id}
                  className="selectable"
                  onClick={() => setFrame(f)}
                >
                  <td className="mono text-muted-foreground">{f.timestamp}</td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setFrame(f)}
                    >
                      {f.id}
                    </Button>
                  </td>
                  <td className="mono">{f.source}</td>
                  <td className="mono">{f.destination}</td>
                  <td className="mono text-muted-foreground">{f.sourceMac}</td>
                  <td className="mono text-muted-foreground">
                    {f.destinationMac}
                  </td>
                  <td>
                    <Badge tone="cyan">{f.vlan}</Badge>
                  </td>
                  <td className={f.type === "ACK" ? "text-success" : "text-primary"}>
                    {f.type}
                  </td>
                  <td className="mono">{f.sequence}</td>
                  <td className="mono">{f.length} B</td>
                  <td>
                    <Badge tone={f.crc === "Valid" ? "success" : "error"}>
                      {f.crc === "Valid" ? "Válido" : "Error"}
                    </Badge>
                  </td>
                  <td className="mono">
                    {translateForwardingDecision(f.decision)}
                  </td>
                  <td>
                    <Badge tone={f.delivery === "Delivered" ? "success" : "warning"}>
                      {translateTransmissionState(f.delivery)}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!frames.length && (
          <Empty>Ninguna trama coincide con los filtros seleccionados.</Empty>
        )}
      </Section>
      {frame && <FrameDetails frame={frame} onClose={() => setFrame(null)} />}
    </>
  );
}

export function Transfers() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<FileTransfer | null>(null);
  const transfers = data.transfers.filter((t) =>
    `${t.name} ${t.id} ${t.source}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="Historial de transferencias"
        description="Sesiones de transferencia de archivos, fragmentos confirmados y métricas de confiabilidad."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadData("netforge-transfers.json", transfers)
            }
          >
            <Download />
            Exportar historial
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar archivos, transferencias o agentes…"
        />
      </div>
      <Section title="Transferencias de archivos" icon={<Files />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {[
                  "ID",
                  "ARCHIVO",
                  "ORIGEN → DESTINO",
                  "TAMAÑO",
                  "PROGRESO",
                  "DURACIÓN",
                  "GOODPUT",
                  "TRAMAS",
                  "REINTENTOS",
                  "ERRORES CRC",
                  "ESTADO",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {transfers.map((t) => (
                <tr
                  key={t.id}
                  className="selectable"
                  onClick={() => setSelected(t)}
                >
                  <td className="mono">{t.id}</td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSelected(t)}
                    >
                      {t.name}
                    </Button>
                  </td>
                  <td className="mono">
                    {t.source} → {t.destination}
                  </td>
                  <td className="mono">{t.size}</td>
                  <td>
                    <Progress value={t.progress} />
                  </td>
                  <td className="mono">{t.duration}</td>
                  <td className="mono">{t.throughput}</td>
                  <td className="mono">{t.frames}</td>
                  <td className="mono">{t.retransmissions}</td>
                  <td className="mono">{t.crcErrors}</td>
                  <td>
                    <Badge
                      tone={
                        t.status === "Completed"
                          ? "success"
                          : t.status === "Failed"
                            ? "error"
                            : "cyan"
                      }
                    >
                      {translateTransferStatus(t.rawStatus ?? t.status)}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!transfers.length && <Empty>No hay transferencias disponibles.</Empty>}
      </Section>
      {selected && (
        <TransferDetails
          transfer={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

export function Logs() {
  const data = useNetwork();
  const [query, setQuery] = useState("");
  const [severity, setSeverity] = useState("all");
  const [category, setCategory] = useState("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [scroll, setScroll] = useState(true);
  const events = data.events.filter(
    (e) =>
      (severity === "all" || e.severity === severity) &&
      (category === "all" || e.category === category) &&
      `${e.message} ${e.category} ${translateEventCategory(e.category)} ${e.timestamp}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="Registro de eventos"
        description="Eventos estructurados de protocolo generados durante la sesión de laboratorio."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadData("netforge-events.json", events)}
          >
            <Download />
            Exportar registro
          </Button>
        }
      />
      <div className="toolbar">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Buscar mensajes o categorías…"
        />
        <select
          aria-label="Gravedad del evento"
          value={severity}
          onChange={(e) => setSeverity(e.target.value)}
        >
          <option value="all">Todas las gravedades</option>
          {(["info", "success", "warning", "error"] as const).map((s) => (
            <option key={s} value={s}>
              {translateSeverity(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="Categoría del evento"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="all">Todas las categorías</option>
          {Array.from(new Set(data.events.map((e) => e.category))).map((c) => (
            <option key={c} value={c}>
              {translateEventCategory(c)} ({c})
            </option>
          ))}
        </select>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={scroll}
            onChange={(e) => setScroll(e.target.checked)}
          />
          Desplazamiento automático
        </label>
      </div>
      <Section
        title="Consola de eventos de sesión"
        icon={<Terminal />}
        action={
          <span className="section-note">{events.length} eventos</span>
        }
      >
        {events.map((e) => (
          <div key={e.id}>
            <Button
              variant="ghost"
              className="h-auto w-full justify-start gap-2 rounded-none border-b border-border px-4 py-3 text-left"
              onClick={() => setExpanded(expanded === e.id ? null : e.id)}
            >
              <time className="mono shrink-0 text-[10px] text-muted-foreground">
                {e.timestamp}
              </time>
              <Badge
                tone={
                  e.severity === "success"
                    ? "success"
                    : e.severity === "warning"
                      ? "warning"
                      : e.severity === "error"
                        ? "error"
                        : "cyan"
                }
              >
                {translateEventCategory(e.category)}
              </Badge>
              <span className="mono shrink-0 text-[10px] text-muted-foreground">
                [{e.category}]
              </span>
              <span className="min-w-0 whitespace-normal text-[11px] text-foreground">
                {e.message}
              </span>
            </Button>
            {expanded === e.id && (
              <div className="m-3 space-y-2">
                <p className="text-xs text-muted-foreground">
                  {describeEventCategory(e.category)}
                </p>
                <pre className="hex-view">
                  {JSON.stringify(e.details, null, 2)}
                </pre>
              </div>
            )}
          </div>
        ))}
        {!events.length && (
          <Empty>Ningún evento coincide con los filtros seleccionados.</Empty>
        )}
      </Section>
    </>
  );
}
