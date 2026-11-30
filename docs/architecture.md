# NetForge Architecture — F06 Logical Switching

## Scope

NetForge separates a browser workspace from a Python 3.12 laboratory backend. F04
implements the FastAPI application factory, WebSocket registration boundary, session
registry, heartbeats, binary-frame validation and observable REST state. It does not
implement switching, forwarding, ARQ, file transfer, persistent storage or cloud
services.

F05 adds an independent Agent Engine. F06 adds a VLAN-scoped dynamic MAC table,
source learning, known unicast, controlled flooding, MAC aging and a server→Agent
forwarding envelope with immutable source-session context.

```text
React / TanStack Start frontend
  │ REST snapshot + commands (future)
  │ WebSocket text control / binary NFP frames (future)
  ▼
FastAPI process
  ├─ session registry and liveness                 [F04]
  ├─ control-plane validator                       [F03/F04]
  ├─ NFP codec + CRC validator                     [F03]
  ├─ event history and REST observation            [F04]
  ├─ logical switch / VLAN MAC table               [F06]
  ├─ Stop-and-Wait ARQ manager                     [future]
  └─ fault-injection scheduler                     [future]
       │
       └─ Python agent WebSocket clients                [F05]
```

## Planned responsibilities

| Component | Responsibility | Not responsible for |
|---|---|---|
| Frontend | Visualization, user intent, demo fixtures, future REST consumption | Encoding NFP, calculating CRC, switching or ARQ |
| Server | Registration, identity checks, switching, VLAN isolation, fault orchestration and observability | Physical Ethernet/WLAN manipulation |
| Agent | Local application payloads, control registration, frame send/receive and ACK handling | Authoritative VLAN assignment or global MAC table |
| NFP codec | Pure bytes ↔ validated frame conversion | Socket I/O or policy decisions |
| Agent Engine | Persistent identity, session lifecycle, heartbeat and DATA construction | Forwarding, ACK inference, ARQ or physical networking |

## Transport boundary

WebSockets provide reliable TCP delivery but NFP deliberately models data-link behavior above it. This is pedagogical: a logical dropped/corrupted NFP message is not evidence of a physical wireless loss. Text WebSocket messages carry JSON control; binary WebSocket messages carry exactly one complete NFP frame.

The Server exposes `GET /health`, `GET /nodes`, `GET /snapshot`, `WS /ws`, and F06
administration under `/api/v1`. A socket
must send `HELLO` before heartbeats or binary frames. The server assigns a fresh
session UUID and default VLAN, binds that identity to the socket, rejects duplicate
online Node ID/MAC values, and emits bounded in-memory events. A received binary
frame is decoded and checked against the registered source MAC and VLAN; it is not
learns its source MAC only after validation. The switch forwards exact NFP bytes in a
19-byte `NE` envelope carrying the authenticated origin session UUID. It does not
generate ACKs in this phase.

## Registry versus MAC table

The Node Registry is authoritative for online identity, session and assigned VLAN; it
is populated by `HELLO`. The MAC table models switch learning, starts empty, and is
indexed by `(VLAN, MAC)`. It is populated only by valid transmitted frames. This keeps
unknown-unicast flooding observable even when the Server knows registered nodes.

## Identity and ownership

The server is authoritative for session ID, online state, virtual MAC uniqueness and VLAN assignment. A client-provided Node ID/MAC is a registration request, not proof of identity. The observed remote IP is diagnostic metadata only. Server-side monotonic time owns heartbeats, aging, ARQ timers, RTT and fault scheduling.

## Frontend contract gap

The current frontend's provisional `/snapshot` and `/commands` adapter expects presentation-shaped data. It has no formal API schema, no session ID in `NetworkFrame`, and only `DATA`, `ACK`, `CONTROL` frame types. NFP v1.0 introduces `FILE_START`, `FILE_CHUNK`, `FILE_END` and session-aware ACK validation. A later integration phase must publish a versioned REST/WebSocket DTO contract and update frontend types together; F04 intentionally makes no frontend edit.

The F04 `/snapshot` is intentionally server-native (`nodes`, `events`,
`protocol_version`) rather than a silent approximation of the frontend's fixture
shape. Aligning that DTO, adding commands, and replacing mock data require an explicit
frontend/backend integration phase.

The F05/F06 Agent API is versioned locally under `/api/v1`; its contract is documented
in [`agent-api.md`](agent-api.md). This local versioning does not imply that F04 server
routes are versioned.

## F06 local administration API

`GET /api/v1/mac-table`, `GET /api/v1/vlans`, and `GET /api/v1/vlans/{vlan_id}` expose
the real process-local switching state. `DELETE /api/v1/mac-table` and
`PUT /api/v1/nodes/{node_id}/vlan` require `X-NetForge-Admin-Token`, exactly matching
the optional `NETFORGE_ADMIN_TOKEN` / `ServerConfig.admin_token`. If no token is
configured, mutations return 403; CORS is not used as authorization.

## Security and operational limits

- No authentication or authorization design is approved yet; use only a trusted laboratory network in future development.
- No persistence is designed. Session, MAC and duplicate caches are process-local and lost on restart.
- Message-size limits, rate limits and backpressure must be specified before exposing a non-laboratory deployment.
- The server must never expose stack traces or secrets through `ERROR` messages.

F07.2B schedules logical latency without blocking the WebSocket receive loop. Each
egress copy is revalidated against its current destination session and VLAN before
delivery, so delayed traffic cannot reach a replacement connection. Packet loss is
evaluated per candidate copy and BER modifies payload bits without recalculating CRC.

### Observación y almacenamiento de archivos (F08)

El registro local acompaña a la trama pendiente durante su escritura y sus reintentos. La confirmación validada actualiza el progreso del chunk o fija el fin del intervalo de FILE_END. El receptor mantiene su propia observación de bytes escritos y publicación. El Server aplica sus condiciones dirigidas a las tramas y reenvía el tráfico. Cada Agent posee en exclusiva su directorio de transferencias y reserva capacidad al aceptar FILE_START. [Ciclo de vida y límites](file-transfer.md).

## Telemetría distribuida F09-D1

Después de `HELLO_ACK`, cada Agent mantiene una tarea periódica de baja prioridad que
crea un snapshot acotado de métricas y resultados locales. El reporter comparte la
serialización de escrituras del WebSocket, cede ante ARQ pendiente y no conserva una
cola. Se cancela con la sesión y una reconexión comienza una nueva secuencia.

El Server valida el mensaje contra el Node Registry y guarda sólo el último reporte
por sesión en un registro acotado. La API mantiene dos planos explícitos:
`server_observed_metrics`, derivados del dispatcher, y `agent_reported_metrics`,
declarados por los extremos. El registro de telemetría no almacena payloads ni
archivos y no sustituye la MAC table, el ACK o el historial local del Agent. Consulta
[el contrato completo](telemetry.md).

## Persistencia histórica F09-D2

Server y Agent incorporan un worker SQLite independiente con cola acotada. El plano
operativo publica eventos hacia la cola sin esperar I/O; los readers REST usan
conexiones separadas y paginación. SQLite conserva resultados y muestras, no estado
vivo: después de reiniciar no existen sockets, MAC table ni ARQ pendientes. Consulta
[esquema, recuperación y modo degradado](persistence.md).
