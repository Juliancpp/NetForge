import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Activity, ArrowRight, GitBranch, Network } from "lucide-react";
import { NetworkChart } from "@/components/charts/network-chart";
import { AgentDetails } from "@/components/networking/inspectors";
import {
  Badge,
  Empty,
  Notice,
  PageHeading,
  Section,
} from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { Button } from "@/components/ui/button";
import { PersistenceHealth } from "@/components/workspace/persistence-health";
import {
  translateDirection,
  translateEventCategory,
  translateTelemetryStatus,
  translateTransferStatus,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import type { Agent } from "@/types/network";

function scalar(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "—";
}

export function ServerTopology() {
  const data = useNetwork();
  const [selected, setSelected] = useState<Agent | null>(null);
  return (
    <>
      <PageHeading
        title="Topología de red interactiva"
        description="Vista lógica del switch NFP agrupada por VLAN y diferenciada de la infraestructura WLAN física declarada."
        action={
          <Button variant="outline" size="sm" asChild>
            <Link to="/server/$section" params={{ section: "flow" }}>
              Flujo de comunicación
              <ArrowRight size={14} />
            </Link>
          </Button>
        }
      />
      {data.connectivity.serverError && (
        <Notice>
          {data.connectivity.serverError} No se sustituye con topología ficticia.
        </Notice>
      )}
      <Notice>
        Topología lógica de conmutación del Servidor NetForge: representa el AP
        físico declarado y las rutas lógicas NFP sobre WebSocket, no un mapa físico
        de radio enlaces Wi‑Fi ni enlaces directos entre pares.
      </Notice>
      <Section
        title="Switch lógico NFP y dispositivos registrados"
        icon={<Network />}
      >
        <NetworkTopology large onSelect={setSelected} />
      </Section>
      {selected && (
        <AgentDetails agent={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}

export function FlowInspector() {
  const data = useNetwork();
  const groups = new Map<string, typeof data.serverEvents>();
  for (const event of [...data.serverEvents].reverse()) {
    const details = event.details;
    const key = [
      scalar(details["origin_session_id"] ?? details["ingress_port"]),
      scalar(details["source_mac"]),
      scalar(details["destination_mac"]),
      scalar(details["sequence_number"]),
      scalar(details["frame_type"]),
      scalar(details["vlan_id"]),
    ].join("|");
    if (key === "—|—|—|—|—|—") continue;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  return (
    <>
      <PageHeading
        title="Flujos NFP correlacionados"
        description="Observaciones agrupadas por sesión origen, MAC, secuencia, tipo y VLAN a partir del flujo de eventos del Servidor."
        action={
          <Button variant="secondary" size="sm" asChild>
            <Link to="/server/$section" params={{ section: "flow" }}>
              Abrir diagrama de secuencia
              <ArrowRight size={14} />
            </Link>
          </Button>
        }
      />
      <Notice>
        Un evento de reenvío o entrega programada confirma solo lo que observó
        el Servidor; la confirmación de aplicación depende del ACK reportado por
        el agente emisor.
      </Notice>
      <Section title="Flujos NFP observados por el Servidor" icon={<GitBranch />}>
        {[...groups.entries()]
          .slice(-64)
          .reverse()
          .map(([key, events]) => {
            const first = events[0];
            return (
              <details
                key={key}
                className="border-b border-border px-4 py-3"
                data-testid="flow-group"
              >
                <summary className="cursor-pointer text-xs">
                  <span className="mono">
                    {scalar(first?.details["source_mac"])} →{" "}
                    {scalar(first?.details["destination_mac"])}
                  </span>
                  <span className="ml-3">
                    VLAN {scalar(first?.details["vlan_id"])} · seq{" "}
                    {scalar(first?.details["sequence_number"])} ·{" "}
                    {scalar(first?.details["frame_type"])}
                  </span>
                </summary>
                <ol className="mt-3 space-y-2">
                  {events.map((event) => (
                    <li key={event.id} className="text-xs">
                      <span className="mono mr-3 text-muted-foreground">
                        {event.timestamp}
                      </span>
                      <strong>
                        {translateEventCategory(event.category)} ({event.category})
                      </strong>{" "}
                      — {event.message}
                    </li>
                  ))}
                </ol>
              </details>
            );
          })}
        {!groups.size && (
          <Empty>No se han observado datos de correlación de tramas.</Empty>
        )}
      </Section>
      <Section
        title="Resultados reportados por los agentes"
        icon={<GitBranch />}
      >
        <div className="table-scroll">
          <table className="data-table" data-testid="distributed-flow-reports">
            <thead>
              <tr>
                <th>Origen de reporte</th>
                <th>Clave del flujo</th>
                <th>Estado</th>
                <th>Intentos</th>
                <th>RTT</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTransmissions.map((item) => (
                <tr key={`${item.reportingSessionId}-${item.id}`}>
                  <td>Reportado por Agent · {item.reportingNodeId}</td>
                  <td className="mono">
                    {item.sourceMac} → {item.destinationMac} · VLAN {item.vlan}{" "}
                    · seq {item.sequence} · {item.frameType}
                  </td>
                  <td>
                    {translateTransmissionState(item.state)} ({item.state})
                  </td>
                  <td>
                    {item.attempts} ({item.retransmissions} reintentos)
                  </td>
                  <td>
                    {item.rttMs === null
                      ? "No disponible"
                      : `${item.rttMs.toFixed(2)} ms`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTransmissions.length && (
          <Empty>
            Ningún agente ha reportado resultados terminales correlacionables.
          </Empty>
        )}
        <p className="p-4 text-xs text-muted-foreground">
          Las observaciones del Servidor y los reportes de los agentes son
          fuentes de evidencia independientes con relojes monotónicos locales no
          sincronizados.
        </p>
      </Section>
    </>
  );
}

export function ServerMetrics() {
  const data = useNetwork();
  const details = data.serverMetricDetails;
  const values: Array<[string, number | null, string, string]> = [
    [
      "Tramas recibidas",
      data.metrics.frames,
      "tramas",
      "Tramas NFP válidas acumuladas en el Servidor",
    ],
    [
      "Tramas rechazadas / CRC",
      details.rejectedFrames,
      "tramas",
      "Desajustes CRC32 o cabecera inválida",
    ],
    [
      "Tramas reenviadas (FORWARD)",
      data.metrics.forwarded,
      "copias",
      "Copias unicast hacia MAC aprendida",
    ],
    [
      "Inundaciones (FLOOD)",
      data.metrics.flooded,
      "decisiones",
      "Tramas a destino MAC desconocido en la VLAN",
    ],
    [
      "Copias por inundación",
      details.floodCopies,
      "copias",
      "Copias egresadas hacia pares de la VLAN",
    ],
    [
      "Tramas filtradas",
      details.filteredFrames,
      "tramas",
      "Descartadas por coincidir puerto de entrada y salida",
    ],
    [
      "Descartes por VLAN",
      details.vlanDrops,
      "tramas",
      "Aislamiento lógico entre dominios VLAN distintos",
    ],
    [
      "Descartes por fallos",
      data.metrics.faultDrops,
      "tramas",
      "Descartes acumulados por reglas o fallos de red",
    ],
    [
      "ACK perdidos (drop_ack)",
      details.ackDrops,
      "ACK",
      "Confirmaciones ACK descartadas por inyección",
    ],
    [
      "Copias corruptas",
      details.corruptedCopies,
      "copias",
      "Tramas alteradas para demostrar fallo CRC32",
    ],
    [
      "Pérdida de tramas",
      details.packetLossDrops,
      "tramas",
      "Descartes probabilísticos por condición de pérdida",
    ],
    [
      "Cola del planificador",
      data.metrics.schedulerQueueDepth,
      "tramas",
      "Entregas programadas pendientes por latencia/jitter",
    ],
    [
      "Entregas activas",
      details.schedulerActive,
      "tramas",
      "Tareas de entrega activas actualmente",
    ],
    [
      "Capacidad del planificador",
      details.schedulerCapacity,
      "máx.",
      "Límite configurado de entregas en cola",
    ],
    [
      "Desbordamientos",
      details.schedulerOverflow,
      "rechazos",
      "Tramas rechazadas por cola llena",
    ],
  ];
  return (
    <>
      <PageHeading
        title="Métricas de rendimiento y laboratorio"
        description="Contadores reales acumulados del Servidor, telemetría distribuida reportada por agentes y guía interpretativa."
      />

      <div className="edu-grid">
        <div className="edu-card">
          <h3>RTT (ms) y Duración</h3>
          <p>
            <strong>RTT</strong> mide el tiempo de ida y vuelta desde el envío de{" "}
            <code>DATA</code> hasta recibir su <code>ACK</code> válido (no mezcla
            relojes entre nodos).
          </p>
        </div>
        <div className="edu-card">
          <h3>Goodput vs Tasa NFP (B/s)</h3>
          <p>
            <strong>Goodput</strong> cuenta solo bytes útiles confirmados de la
            aplicación; <strong>Tasa NFP</strong> incluye cabecera (24 B), CRC32
            (4 B) y retransmisiones.
          </p>
        </div>
        <div className="edu-card">
          <h3>Retransmisiones y Duplicados</h3>
          <p>
            Las <strong>retransmisiones</strong> reflejan reintentos ARQ tras
            timeout o corrupción; los <strong>duplicados</strong> ocurren si se
            pierde un ACK y el receptor recibe de nuevo la misma secuencia.
          </p>
        </div>
        <div className="edu-card">
          <h3>Errores CRC, Descartes y Reenvíos</h3>
          <p>
            Los <strong>errores CRC</strong> detectan alteración de bits en
            tránsito; los <strong>descartes</strong> muestran bloqueo VLAN o
            pérdida inducida; <strong>FORWARD</strong> indica tabla MAC aprendida.
          </p>
        </div>
      </div>

      <div className="metric-grid">
        {values.map(([label, value, unit, note]) => (
          <div className="metric" key={label}>
            <div className="metric-label">{label}</div>
            <div className="metric-value">
              {value === null ? (
                <span className="text-sm text-muted-foreground">
                  No disponible
                </span>
              ) : (
                <>
                  {value.toLocaleString("es-EC", { maximumFractionDigits: 2 })}
                  <span className="metric-unit">{unit}</span>
                </>
              )}
            </div>
            <div className="metric-note text-muted-foreground">{note}</div>
          </div>
        ))}
      </div>

      <Section
        title="Tasa NFP muestreada localmente (tramas/s)"
        icon={<Activity />}
        action={
          <span className="section-note">
            Últimos {data.metrics.history.length} sondeos · en memoria de sesión
          </span>
        }
      >
        <NetworkChart metric="fps" />
        <div className="legend">
          La tasa (tramas/s) se calcula únicamente por diferencias entre sondeos
          consecutivos del navegador. Valores sin datos aparecen como huecos.
        </div>
      </Section>

      <Section title="Telemetría distribuida por Agente" icon={<Activity />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="distributed-telemetry">
            <thead>
              <tr>
                <th>Agente</th>
                <th>Frescura</th>
                <th>Sesión / Proceso</th>
                <th>Reporte</th>
                <th>RTT (ms)</th>
                <th>Reintentos / CRC</th>
                <th>Entregas / Duplicados</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTelemetry.map((item) => (
                <tr
                  key={item.sessionId}
                  data-testid={`telemetry-${item.nodeId}`}
                >
                  <td>
                    {item.nodeId}
                    <small className="block mono">
                      {item.virtualMac} · VLAN {item.vlan}
                    </small>
                  </td>
                  <td>
                    <span
                      className={
                        item.status === "AVAILABLE"
                          ? "text-success"
                          : "text-warning"
                      }
                    >
                      {translateTelemetryStatus(item.status)} ({item.status})
                    </span>
                    <small className="block">
                      {item.receivedAt ?? "Nunca reportado"}
                      {item.ageSeconds === null
                        ? ""
                        : ` · hace ${item.ageSeconds.toFixed(1)} s`}
                    </small>
                  </td>
                  <td className="mono">
                    {item.sessionId}
                    <small className="block">
                      {item.processInstanceId ?? "No disponible"}
                    </small>
                  </td>
                  <td>
                    {item.reportSequence ?? "—"}
                    <small className="block">
                      {item.measurementTimestamp ?? "No disponible"}
                    </small>
                  </td>
                  <td>
                    {item.metrics?.["average_rtt_ms"] == null
                      ? "No disponible"
                      : `${Number(item.metrics["average_rtt_ms"]).toFixed(2)} ms`}
                  </td>
                  <td>
                    {item.metrics?.["retransmissions"] ?? "—"} /{" "}
                    {item.metrics?.["crc_errors"] ?? "—"}
                  </td>
                  <td>
                    {item.metrics?.["delivered_transmissions"] ?? "—"} ent. ·{" "}
                    {item.metrics?.["failed_transmissions"] ?? "—"} fall. ·{" "}
                    {item.metrics?.["duplicate_frames"] ?? "—"} dup.
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTelemetry.length && (
          <Empty>Ningún agente ha reportado telemetría todavía.</Empty>
        )}
      </Section>

      <div className="overview-grid">
        <Section title="Observado directamente por Server" icon={<Activity />}>
          <dl className="detail-list p-5">
            <div>
              <dt>Tramas recibidas</dt>
              <dd>{data.metrics.frames} tramas</dd>
            </div>
            <div>
              <dt>Errores CRC observados por Server</dt>
              <dd>{data.serverMetricDetails.rejectedFrames} tramas</dd>
            </div>
            <div>
              <dt>Tramas reenviadas (FORWARD)</dt>
              <dd>{data.metrics.forwarded} copias</dd>
            </div>
            <div>
              <dt>Descartes por aislamiento VLAN</dt>
              <dd>{data.serverMetricDetails.vlanDrops} tramas</dd>
            </div>
          </dl>
        </Section>
        <Section title="Agregado reportado por Agents" icon={<Activity />}>
          <dl className="detail-list p-5">
            <div>
              <dt>Transmisiones originales</dt>
              <dd>
                {data.agentReportedMetrics["original_transmissions"] ??
                  "No disponible"}
              </dd>
            </div>
            <div>
              <dt>Retransmisiones (ARQ)</dt>
              <dd>
                {data.agentReportedMetrics["retransmissions"] ??
                  "No disponible"}
              </dd>
            </div>
            <div>
              <dt>Errores CRC reportados</dt>
              <dd>
                {data.agentReportedMetrics["crc_errors"] ?? "No disponible"}
              </dd>
            </div>
            <div>
              <dt>RTT promedio ponderado</dt>
              <dd>
                {data.agentReportedMetrics["average_rtt_ms"] == null
                  ? "No disponible"
                  : `${Number(data.agentReportedMetrics["average_rtt_ms"]).toFixed(2)} ms`}
              </dd>
            </div>
          </dl>
        </Section>
      </div>
      <PersistenceHealth
        value={data.serverPersistence}
        scope="Servidor"
        testScope="server"
      />
    </>
  );
}

export function ServerTransfers() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Historial de transferencias"
        description="Resúmenes de transferencias salientes y entrantes reportados de forma independiente por cada agente."
      />
      <Notice>
        El Servidor almacena únicamente metadatos de telemetría. El contenido de
        archivos permanece solo en el agente emisor/receptor.
      </Notice>
      <Section
        title="Transferencias reportadas por agentes"
        icon={<Activity />}
      >
        <div className="table-scroll">
          <table className="data-table" data-testid="server-transfer-history">
            <thead>
              <tr>
                <th>UUID</th>
                <th>Emisor reporte / Dirección</th>
                <th>Origen → Destino</th>
                <th>Estado</th>
                <th>Progreso</th>
                <th>Rendimiento</th>
                <th>Integridad</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTransfers.map((item) => (
                <tr
                  key={`${item.reportingSessionId}-${item.id}-${item.direction}`}
                >
                  <td className="mono">{item.id}</td>
                  <td>
                    {item.reportingNodeId} ·{" "}
                    {translateDirection(item.direction)}
                    <small className="block mono">
                      {item.reportingSessionId}
                    </small>
                  </td>
                  <td>
                    {item.source} → {item.destination}
                    <small className="block">VLAN {item.vlan}</small>
                  </td>
                  <td>
                    <Badge
                      tone={
                        item.status === "COMPLETED"
                          ? "success"
                          : item.status === "FAILED"
                            ? "error"
                            : "cyan"
                      }
                    >
                      {translateTransferStatus(item.status)} ({item.status})
                    </Badge>
                    <small className="block">
                      {translateTelemetryStatus(item.telemetryStatus)} (
                      {item.telemetryStatus})
                    </small>
                  </td>
                  <td>
                    {item.confirmedBytes.toLocaleString("es-EC")} /{" "}
                    {item.totalBytes.toLocaleString("es-EC")} B
                    <small className="block">
                      {item.completedChunks} / {item.totalChunks} fragmentos
                    </small>
                  </td>
                  <td>
                    {item.durationMs === null
                      ? "No disponible"
                      : `${item.durationMs.toFixed(1)} ms`}
                    <small className="block">
                      Goodput{" "}
                      {item.goodput === null
                        ? "—"
                        : `${item.goodput.toFixed(1)} B/s`}{" "}
                      · NFP{" "}
                      {item.nfpRate === null
                        ? "—"
                        : `${item.nfpRate.toFixed(1)} B/s`}{" "}
                      · {item.retransmissions ?? "—"} reintentos
                    </small>
                  </td>
                  <td>
                    {item.integrityVerified === null
                      ? "No disponible"
                      : item.integrityVerified
                        ? "Verificada"
                        : "Fallida"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTransfers.length && (
          <Empty>No se han reportado resúmenes de transferencias.</Empty>
        )}
      </Section>
    </>
  );
}
