# NetForge

NetForge is a distributed computer-network laboratory for CMP 4005 at USFQ. It
combines a TanStack Start frontend with Python 3.12 Server and Agent services to study
a deliberately simulated application-layer protocol.

## Current phase

La rama Classroom Edition reutiliza el Browser Agent validado para ofrecer `/join`
en una WLAN controlada, con admisión Server-side, workspace de mensajes NFP y una
sección docente con QR y participantes reales. Instalación, launcher, seguridad y
limitaciones están en [docs/classroom.md](docs/classroom.md).

F09-E prepares the integrated system as a Release Candidate for manual validation.
The real-data dashboards cover switching, VLAN administration, ARQ, fault injection,
file transfer, distributed telemetry and SQLite history. Fixtures remain available
only through an explicit development setting; they are not a fallback for an
unavailable backend. F10 physical-WLAN validation has not begun.

F06 implemented the logical switch: dynamic MAC learning, VLAN-scoped flooding and
unicast forwarding, MAC aging, and a forwarding envelope with origin-session context.

F07 adds bounded Stop-and-Wait ARQ for DATA, ACK validation using envelope session
context, duplicate suppression, timeout/retry state, and protected one-shot DATA/ACK
drop experiments. See [reliability](docs/reliability.md) and
[fault injection](docs/fault-injection.md).

F07.2B adds a bounded logical delivery scheduler with directed latency, seeded jitter,
packet loss and payload BER conditions. These are NFP experiments above WebSockets,
not physical WLAN measurements.

F02 defined NFP v1.0 and prepared Python package metadata. F03 implemented frame
encoding and CRC utilities; F04 implemented the Server boundary.

F04 adds a local FastAPI server boundary: session registration over WebSocket,
heartbeats, binary NFP validation, event observation and read-only REST endpoints.
It still does not forward frames, implement ARQ, or connect the frontend.

F05 adds a standalone Agent Engine with persisted logical identity, local loopback API,
session registration, heartbeats, reconnect and NFP DATA transmission to the server.
The server records the frame but does not yet forward it to another Agent.

## Repository layout

| Directory | Purpose |
|---|---|
| `frontend/` | TanStack Start / React dashboards and typed real API adapters |
| `backend/` | FastAPI Server and Agent engines, NFP, telemetry and persistence |
| `docs/` | Protocol, architecture, and experiment specifications |
| `scripts/` | Reproducible launchers and acceptance tooling |

## NFP v1.0

NFP is an experimental protocol that carries binary application messages through WebSockets over TCP/IP. It models virtual MAC learning, VLAN isolation, CRC32 and Stop-and-Wait ARQ for educational purposes. NFP frames are **not** physical Ethernet frames and NetForge does not manipulate WLAN hardware.

See [the protocol specification](docs/protocol.md), [architecture baseline](docs/architecture.md), and [experiment notes](docs/experiments.md).

## Local setup

Frontend instructions are in [`frontend/README.md`](frontend/README.md). For the Python package after activating a Python 3.12 virtual environment:

```sh
python -m pip install -e "./backend[dev]"
python -m pip check
```

Run a configurable local Server after installation:

```sh
NETFORGE_ADMIN_TOKEN='replace-with-a-lab-token' PYTHONPATH=backend \
  .venv/bin/python scripts/server_api.py --host 127.0.0.1 --port 8000 \
  --db /tmp/netforge/server.sqlite3 \
  --cors-origin http://127.0.0.1:5173
```

It exposes `GET /health`, `GET /nodes`, `GET /snapshot`, and `WS /ws`.

F06 adds `GET /api/v1/mac-table`, `GET /api/v1/vlans`, and protected mutations
`DELETE /api/v1/mac-table` / `PUT /api/v1/nodes/{node_id}/vlan`. Configure the local
administrator token in `ServerConfig`; requests must carry `X-NetForge-Admin-Token`.

Run an Agent API in another terminal; set a distinct identity, data directory and
SQLite file for every instance:

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py \
  --node-id node-a --virtual-mac 02:00:00:00:00:01 \
  --server-url ws://127.0.0.1:8000/ws \
  --data-dir /tmp/netforge/node-a \
  --persistence-db /tmp/netforge/node-a.sqlite3 \
  --host 127.0.0.1 --port 8001
```

For a frontend-free diagnostic Agent, use:

```sh
cd ..
python scripts/agent.py --node-id node-a --server-url ws://127.0.0.1:8000/ws \
  --data-dir /tmp/netforge-node-a --virtual-mac 02:00:00:00:00:01 \
  --destination 02:00:00:00:00:02 --message "test DATA"
```

See [Agent API documentation](docs/agent-api.md) for the local contract and F06 limits.

NetForge uses local SQLite files only; it requires no cloud service. Administrative
tokens belong in process environment variables and must not use a public `VITE_*`
variable.

F07 final-gate validation covers concurrent bidirectional delivery, one-pending-frame
admission, ACK/timeout races, disconnect cancellation, and VLAN changes while waiting
for an ACK. The scheduler uses bounded concurrent delivery and a write timeout; these
tests run over loopback WebSockets and are not WLAN measurements.

### Transferencias locales de archivos (F08)

Cada Agent admite una subida multipart en segundo plano, expone el progreso por UUID y permite descargar los archivos recibidos y verificados. El historial también está disponible en el snapshot local. [Contrato y ejemplos con curl](docs/file-transfer.md).

El Agent mide goodput y tasa NFP por UUID hasta el ACK final. La validación loopback incluye latencia en ambos sentidos, retransmisión, limpieza y aislamiento VLAN. [Resultados y reproducción](docs/experiments.md#rendimiento-de-archivos-f08).

### Integración frontend real (F09-A)

Los Overview de Server y Agent consumen APIs REST tipadas y eventos WebSocket reales. El modo real es el predeterminado, con polling cada segundo, reconexión acotada y estados separados para Server REST, Agent REST, NFP y eventos. Las direcciones, variables públicas y comandos para levantar un Server, dos Agents y Vite están en [la guía de integración](docs/frontend-integration.md).

### Dashboard y administración Server (F09-B)

Topology, Agents, MAC Table, VLAN Manager, Traffic, Flow Inspector, Fault Injection, Network Conditions, Metrics y Logs consumen el estado real del Server. Las mutaciones requieren `X-NetForge-Admin-Token`; la UI solicita el valor explícitamente y lo conserva sólo en memoria. La topología es lógica NFP y no pretende representar WLAN física. Consulta [el contrato y las pruebas reproducibles](docs/server-dashboard.md).

### Dashboard Agent (F09-C)

Connection, Messages, File Transfer, Frame Inspector y Agent Metrics consumen los endpoints locales reales. Dos interfaces Agent pueden intercambiar DATA con estado ARQ, transferir y descargar archivos verificados, inspeccionar frames NFP/ACK y observar fallos CRC sin fallback automático a fixtures. Consulta [la guía del Agent Dashboard](docs/agent-dashboard.md).

### Telemetría distribuida (F09-D1)

Cada Agent reporta métricas y resúmenes acotados mediante control JSON sobre su
WebSocket existente. El Server correlaciona el reporte con la sesión registrada,
distingue datos disponibles, obsoletos y offline, y expone `/api/v1/telemetry`,
`/api/v1/transmissions` y `/api/v1/transfers`. No se envían payloads, nombres o
contenido de archivos y las observaciones del Server permanecen separadas de las
declaradas por Agents. Consulta [contrato, límites y ejemplos](docs/telemetry.md).

### Persistencia histórica (F09-D2)

Server y cada Agent conservan sesiones, eventos y resultados experimentales en bases
SQLite independientes mediante colas acotadas. Los reinicios no restauran sockets,
MAC learning ni ARQ, pero los archivos entrantes verificados siguen descargables por
su UUID después de revalidar tamaño y SHA-256. Consulta el [esquema, endpoints,
retención y recuperación](docs/persistence.md).

### Observabilidad distribuida e histórica (F09-D3)

El Server Dashboard presenta telemetría por Agent con frescura y procedencia, compara
observaciones del switch con contadores reportados, correlaciona resultados y consulta
las cinco categorías SQLite con filtros y paginación. Los Agents separan historial
operativo y persistente, conservan descargas verificadas después de reiniciar y
muestran el estado de la cola SQLite sin ocultar degradación. Las vistas, endpoints y
pruebas Chrome headless están documentados en [integración frontend](docs/frontend-integration.md).

### Release Candidate (F09-E)

La preparación RC consolida launchers configurables, una aceptación integral de siete
escenarios y evidencia reproducible sin modificar NFP, ARQ ni switching. Consulta
[estado y validación manual](docs/release-candidate.md). La topología preliminar de tres
computadores, firewall limitado, CORS y diagnóstico WLAN está en la
[guía del laboratorio físico](docs/physical-lab.md). F09-E permanece pendiente hasta
que el operador ejecute y confirme la matriz manual; F10 no ha comenzado.
