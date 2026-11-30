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

const columns: Record<Category, Array<[string, string]>> = {
  sessions: [
    ["node_id", "Node"],
    ["session_id", "Session"],
    ["virtual_mac", "MAC"],
    ["vlan_id", "VLAN"],
    ["connected_at", "Connected"],
    ["disconnected_at", "Disconnected"],
  ],
  events: [
    ["occurred_at", "Timestamp"],
    ["event_type", "Event"],
    ["node_id", "Node"],
    ["session_id", "Session"],
    ["vlan_id", "VLAN"],
    ["frame_type", "Frame"],
  ],
  telemetry: [
    ["received_at", "Received"],
    ["node_id", "Node"],
    ["reporting_session", "Session"],
    ["process_instance_id", "Process"],
    ["report_sequence", "Report"],
    ["measurement_timestamp", "Measured"],
  ],
  transmissions: [
    ["updated_at", "Updated"],
    ["transmission_id", "Transmission"],
    ["reporting_session", "Session"],
    ["frame_type", "Frame"],
    ["state", "State"],
    ["retry_count", "Retries"],
  ],
  transfers: [
    ["updated_at", "Updated"],
    ["transfer_id", "Transfer UUID"],
    ["reporting_session", "Session"],
    ["direction", "Direction"],
    ["status", "Status"],
    ["confirmed_bytes", "Confirmed bytes"],
  ],
};

function show(value: unknown) {
  if (value === null || value === undefined || value === "")
    return "Unavailable";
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
              ? reason.message
              : "Historical query failed.",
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
      const process = String(row["process_instance_id"] ?? "unknown");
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
                process: "process boundary",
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
        title="Historical Data"
        description="Bounded, paginated SQLite history. Live operational state is intentionally separate."
        action={
          <Button onClick={() => setRevision((value) => value + 1)}>
            <RefreshCw /> Refresh
          </Button>
        }
      />
      <Section title="Historical query" icon={<Database />}>
        <div className="toolbar flex-wrap" data-testid="history-controls">
          <label>
            Category
            <select
              data-testid="history-category"
              value={category}
              onChange={(event) =>
                changeFilters(() => setCategory(event.target.value as Category))
              }
            >
              {categories.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          {(category === "sessions" ||
            category === "events" ||
            category === "telemetry") && (
            <label>
              Node ID
              <input
                aria-label="Historical Node ID"
                value={filters.node_id}
                onChange={(event) => setFilter("node_id", event.target.value)}
              />
            </label>
          )}
          <label>
            Session UUID
            <input
              aria-label="Historical session UUID"
              value={filters.session_id}
              onChange={(event) => setFilter("session_id", event.target.value)}
            />
          </label>
          {(category === "sessions" ||
            category === "events" ||
            category === "telemetry" ||
            category === "transfers") && (
            <label>
              VLAN
              <input
                aria-label="Historical VLAN"
                type="number"
                min={0}
                max={4094}
                value={filters.vlan_id}
                onChange={(event) => setFilter("vlan_id", event.target.value)}
              />
            </label>
          )}
          {category === "events" && (
            <label>
              Event type
              <input
                aria-label="Historical event type"
                value={filters.event_type}
                onChange={(event) =>
                  setFilter("event_type", event.target.value)
                }
              />
            </label>
          )}
          {(category === "transmissions" || category === "transfers") && (
            <label>
              Status
              <input
                aria-label="Historical status"
                value={filters.status}
                onChange={(event) => setFilter("status", event.target.value)}
              />
            </label>
          )}
          {category === "transmissions" && (
            <label>
              Frame type
              <input
                aria-label="Historical frame type"
                value={filters.frame_type}
                onChange={(event) =>
                  setFilter("frame_type", event.target.value)
                }
              />
            </label>
          )}
          {category === "transfers" && (
            <>
              <label>
                Transfer UUID
                <input
                  aria-label="Historical transfer UUID"
                  value={filters.transfer_id}
                  onChange={(event) =>
                    setFilter("transfer_id", event.target.value)
                  }
                />
              </label>
              <label>
                Direction
                <select
                  aria-label="Historical direction"
                  value={filters.direction}
                  onChange={(event) =>
                    setFilter("direction", event.target.value)
                  }
                >
                  <option value="">Any</option>
                  <option value="outgoing">Outgoing</option>
                  <option value="incoming">Incoming</option>
                </select>
              </label>
            </>
          )}
          <label>
            From
            <input
              aria-label="Historical start"
              type="datetime-local"
              value={start}
              onChange={(event) =>
                changeFilters(() => setStart(event.target.value))
              }
            />
          </label>
          <label>
            To
            <input
              aria-label="Historical end"
              type="datetime-local"
              value={end}
              onChange={(event) =>
                changeFilters(() => setEnd(event.target.value))
              }
            />
          </label>
          <label>
            Page size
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
          <Notice>{error} No synthetic historical rows are substituted.</Notice>
        )}
        {loading ? (
          <Empty>Loading persisted {category}…</Empty>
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
          !error && <Empty>No persisted {category} match this query.</Empty>
        )}
        <div className="toolbar justify-end">
          <span className="section-note">
            Rows {rows.length ? offset + 1 : 0}–{offset + rows.length}; the API
            does not expose a fabricated total.
          </span>
          <Button
            variant="outline"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            disabled={!hasMore || loading}
            onClick={() => setOffset(offset + limit)}
          >
            Next
          </Button>
        </div>
      </Section>
      {category === "telemetry" && chart.length > 0 && (
        <Section title="Persisted telemetry samples" icon={<Database />}>
          <div className="chart-wrap" data-testid="history-telemetry-chart">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chart}>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis dataKey="time" minTickGap={40} />
                <YAxis />
                <Tooltip />
                <Line
                  dataKey="rtt"
                  name="Average RTT (ms)"
                  stroke="var(--primary)"
                  dot={false}
                  connectNulls={false}
                />
                <Line
                  dataKey="retransmissions"
                  name="Retransmissions"
                  stroke="var(--warning)"
                  dot={false}
                  connectNulls={false}
                />
                <Line
                  dataKey="crc"
                  name="CRC errors"
                  stroke="var(--destructive)"
                  dot={false}
                  connectNulls={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="legend">
            Each sample retains its session and process identity in the table.
            Missing values remain gaps; process resets are not joined into
            derived rates.
          </p>
        </Section>
      )}
    </>
  );
}
