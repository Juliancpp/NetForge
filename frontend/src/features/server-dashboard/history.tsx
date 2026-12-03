import { useEffect, useMemo, useState } from "react";
import { Database, RefreshCw } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Empty, Notice, PageHeading, Section } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { translateBackendError } from "@/lib/i18n/es";
import { observabilityApi } from "@/services/observability";

const categories = [
  "sessions",
  "events",
  "telemetry",
  "transmissions",
  "transfers",
] as const;
type Category = (typeof categories)[number];
type HistoryRow = Record<string, unknown>;

const categoryLabels: Record<Category, string> = {
  sessions: "Sesiones (sessions)",
  events: "Eventos (events)",
  telemetry: "Telemetría (telemetry)",
  transmissions: "Transmisiones (transmissions)",
  transfers: "Transferencias (transfers)",
};

const columns: Record<Category, Array<[string, string]>> = {
  sessions: [
    ["node_id", "Nodo"],
    ["session_id", "Sesión"],
    ["virtual_mac", "MAC virtual"],
    ["vlan_id", "VLAN"],
    ["connected_at", "Conectado"],
    ["disconnected_at", "Desconectado"],
  ],
  events: [
    ["occurred_at", "Fecha/Hora"],
    ["event_type", "Evento"],
    ["node_id", "Nodo"],
    ["session_id", "Sesión"],
    ["vlan_id", "VLAN"],
    ["frame_type", "Trama"],
  ],
  telemetry: [
    ["received_at", "Recibido"],
    ["node_id", "Nodo"],
    ["reporting_session", "Sesión"],
    ["process_instance_id", "Proceso"],
    ["report_sequence", "Reporte"],
    ["measurement_timestamp", "Medido"],
  ],
  transmissions: [
    ["updated_at", "Actualizado"],
    ["transmission_id", "Transmisión"],
    ["reporting_session", "Sesión"],
    ["frame_type", "Trama"],
    ["state", "Estado"],
    ["retry_count", "Reintentos"],
  ],
  transfers: [
    ["updated_at", "Actualizado"],
    ["transfer_id", "UUID transferencia"],
    ["reporting_session", "Sesión"],
    ["direction", "Dirección"],
    ["status", "Estado"],
    ["confirmed_bytes", "Bytes confirmados"],
  ],
};

function show(value: unknown) {
  if (value === null || value === undefined || value === "")
    return "No disponible";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function HistoricalDashboard() {
  const [category, setCategory] = useState<Category>("sessions");
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState({
    node_id: "",
    session_id: "",
    vlan_id: "",
    event_type: "",
    status: "",
    frame_type: "",
    transfer_id: "",
    direction: "",
  });
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    const allowed: Record<Category, Array<keyof typeof filters>> = {
      sessions: ["node_id", "session_id", "vlan_id"],
      events: ["node_id", "session_id", "vlan_id", "event_type"],
      telemetry: ["node_id", "session_id", "vlan_id"],
      transmissions: ["session_id", "status", "frame_type"],
      transfers: [
        "session_id",
        "transfer_id",
        "status",
        "direction",
        "vlan_id",
      ],
    };
    for (const key of allowed[category]) {
      if (filters[key]) query.set(key, filters[key]);
    }
    if (start) query.set("start", new Date(start).toISOString());
    if (end) query.set("end", new Date(end).toISOString());
    setLoading(true);
    setError(null);
    void observabilityApi
      .serverHistory(category, query, controller.signal)
      .then((page) => {
        setRows(page.items);
        setHasMore(page.has_more);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(
            reason instanceof Error
              ? translateBackendError(reason.message)
              : "Falló la consulta al historial.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [category, end, filters, limit, offset, revision, start]);

  const chart = useMemo(() => {
    if (category !== "telemetry") return [];
    let previousProcess: string | null = null;
    return [...rows].reverse().flatMap((row) => {
      const metrics = row["metrics"];
      const values =
        typeof metrics === "object" && metrics !== null
          ? (metrics as HistoryRow)
          : {};
      const process = String(row["process_instance_id"] ?? "desconocido");
      const point = {
        time: String(row["measurement_timestamp"] ?? row["received_at"] ?? ""),
        process,
        rtt:
          typeof values["average_rtt_ms"] === "number"
            ? values["average_rtt_ms"]
            : null,
        retransmissions:
          typeof values["retransmissions"] === "number"
            ? values["retransmissions"]
            : null,
        crc:
          typeof values["crc_errors"] === "number"
            ? values["crc_errors"]
            : null,
      };
      const gap =
        previousProcess !== null && previousProcess !== process
          ? [
              {
                time: point.time,
                process: "límite de proceso",
                rtt: null,
                retransmissions: null,
                crc: null,
              },
            ]
          : [];
      previousProcess = process;
      return [...gap, point];
    });
  }, [category, rows]);

  const changeFilters = (update: () => void) => {
    setOffset(0);
    update();
  };
  const setFilter = (name: keyof typeof filters, value: string) =>
    changeFilters(() =>
      setFilters((current) => ({ ...current, [name]: value })),
    );

  return (
    <>
      <PageHeading
        title="Historial persistente (SQLite)"
        description="Registros paginados guardados en disco SQLite. Es independiente del estado vivo en memoria RAM (como la tabla MAC activa)."
        action={
          <Button onClick={() => setRevision((value) => value + 1)}>
            <RefreshCw /> Actualizar
          </Button>
        }
      />
      <Notice>
        Diferencia clave: el historial mostrado aquí proviene de escritura
        asíncrona en disco (SQLite) para auditoría posterior, mientras que la
        tabla MAC y las sesiones activas operan en memoria RAM del switch NFP.
      </Notice>
      <Section title="Consulta histórica" icon={<Database />}>
        <div className="toolbar flex-wrap" data-testid="history-controls">
          <label className="field-label">
            Categoría
            <select
              data-testid="history-category"
              value={category}
              onChange={(event) =>
                changeFilters(() => setCategory(event.target.value as Category))
              }
            >
              {categories.map((value) => (
                <option key={value} value={value}>
                  {categoryLabels[value]}
                </option>
              ))}
            </select>
          </label>
          {(category === "sessions" ||
            category === "events" ||
            category === "telemetry") && (
            <label className="field-label">
              Node ID
              <input
                aria-label="Node ID histórico"
                value={filters.node_id}
                onChange={(event) => setFilter("node_id", event.target.value)}
              />
            </label>
          )}
          <label className="field-label">
            UUID de sesión
            <input
              aria-label="UUID de sesión histórico"
              value={filters.session_id}
              onChange={(event) => setFilter("session_id", event.target.value)}
            />
          </label>
          {(category === "sessions" ||
            category === "events" ||
            category === "telemetry" ||
            category === "transfers") && (
            <label className="field-label">
              VLAN
              <input
                aria-label="VLAN histórica"
                type="number"
                min={0}
                max={4094}
                value={filters.vlan_id}
                onChange={(event) => setFilter("vlan_id", event.target.value)}
              />
            </label>
          )}
          {category === "events" && (
            <label className="field-label">
              Tipo de evento
              <input
                aria-label="Tipo de evento histórico"
                value={filters.event_type}
                onChange={(event) =>
                  setFilter("event_type", event.target.value)
                }
              />
            </label>
          )}
          {(category === "transmissions" || category === "transfers") && (
            <label className="field-label">
              Estado
              <input
                aria-label="Estado histórico"
                value={filters.status}
                onChange={(event) => setFilter("status", event.target.value)}
              />
            </label>
          )}
          {category === "transmissions" && (
            <label className="field-label">
              Tipo de trama
              <input
                aria-label="Tipo de trama histórico"
                value={filters.frame_type}
                onChange={(event) =>
                  setFilter("frame_type", event.target.value)
                }
              />
            </label>
          )}
          {category === "transfers" && (
            <>
              <label className="field-label">
                UUID de transferencia
                <input
                  aria-label="UUID de transferencia histórico"
                  value={filters.transfer_id}
                  onChange={(event) =>
                    setFilter("transfer_id", event.target.value)
                  }
                />
              </label>
              <label className="field-label">
                Dirección
                <select
                  aria-label="Dirección histórica"
                  value={filters.direction}
                  onChange={(event) =>
                    setFilter("direction", event.target.value)
                  }
                >
                  <option value="">Cualquiera</option>
                  <option value="outgoing">Saliente (outgoing)</option>
                  <option value="incoming">Entrante (incoming)</option>
                </select>
              </label>
            </>
          )}
          <label className="field-label">
            Desde
            <input
              aria-label="Inicio histórico"
              type="datetime-local"
              value={start}
              onChange={(event) =>
                changeFilters(() => setStart(event.target.value))
              }
            />
          </label>
          <label className="field-label">
            Hasta
            <input
              aria-label="Fin histórico"
              type="datetime-local"
              value={end}
              onChange={(event) =>
                changeFilters(() => setEnd(event.target.value))
              }
            />
          </label>
          <label className="field-label">
            Tamaño de página
            <select
              data-testid="history-page-size"
              value={limit}
              onChange={(event) =>
                changeFilters(() =>
                  setLimit(Math.min(200, Number(event.target.value))),
                )
              }
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={200}>200</option>
            </select>
          </label>
        </div>
        {error && (
          <Notice>{error} No se sustituyen filas históricas ficticias.</Notice>
        )}
        {loading ? (
          <Empty>Cargando registros persistidos ({category})…</Empty>
        ) : rows.length ? (
          <div className="table-scroll">
            <table className="data-table" data-testid="history-table">
              <thead>
                <tr>
                  {columns[category].map(([key, label]) => (
                    <th key={key}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr
                    key={String(
                      row["event_id"] ??
                        row["session_id"] ??
                        row["transmission_id"] ??
                        row["transfer_id"] ??
                        `${offset}-${index}`,
                    )}
                  >
                    {columns[category].map(([key]) => (
                      <td
                        key={key}
                        className={
                          key.includes("id") || key.includes("session")
                            ? "mono"
                            : undefined
                        }
                      >
                        {show(row[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !error && (
            <Empty>
              No hay registros persistidos en {category} que coincidan con esta
              consulta.
            </Empty>
          )
        )}
        <div className="toolbar justify-end px-4 py-3">
          <span className="section-note">
            Filas {rows.length ? offset + 1 : 0}–{offset + rows.length}; la API
            evita fabricar totales ficticios.
          </span>
          <Button
            variant="outline"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            disabled={!hasMore || loading}
            onClick={() => setOffset(offset + limit)}
          >
            Siguiente
          </Button>
        </div>
      </Section>
      {category === "telemetry" && chart.length > 0 && (
        <Section
          title="Muestras de telemetría persistidas en SQLite"
          icon={<Database />}
        >
          <div className="chart-wrap" data-testid="history-telemetry-chart">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chart}>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis dataKey="time" minTickGap={40} />
                <YAxis />
                <Tooltip />
                <Line
                  dataKey="rtt"
                  name="RTT promedio (ms)"
                  stroke="var(--primary)"
                  dot={false}
                  connectNulls={false}
                />
                <Line
                  dataKey="retransmissions"
                  name="Retransmisiones"
                  stroke="var(--warning)"
                  dot={false}
                  connectNulls={false}
                />
                <Line
                  dataKey="crc"
                  name="Errores CRC"
                  stroke="var(--destructive)"
                  dot={false}
                  connectNulls={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="legend">
            Cada muestra conserva su sesión e instancia de proceso. Los valores
            ausentes permanecen como huecos y no se interpolan reinicios de
            proceso.
          </p>
        </Section>
      )}
    </>
  );
}
