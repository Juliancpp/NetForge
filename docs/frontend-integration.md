# Integración frontend F09-A–F09-C

El frontend conserva los layouts, navegación, tablas, React Flow, Recharts y componentes compartidos recuperados. El modo normal consume las APIs reales. Los fixtures sólo se activan con `VITE_USE_MOCK_DATA=true`.

## Direcciones y variables públicas

| Variable | Predeterminado | Responsabilidad |
| --- | --- | --- |
| `VITE_NETFORGE_SERVER_REST_URL` | `http://127.0.0.1:8000` | Observación REST global del Server |
| `VITE_NETFORGE_SERVER_NFP_URL` | `ws://127.0.0.1:8000/ws` | Dirección NFP mostrada y usada por el Agent, distinta de REST |
| `VITE_NETFORGE_AGENT_REST_URL` | `http://127.0.0.1:8001` | API local del Agent que observa el navegador |
| `VITE_NETFORGE_AGENT_EVENTS_URL` | `ws://127.0.0.1:8001/ws/v1/events` | Eventos locales del Agent |
| `VITE_NETFORGE_POLL_INTERVAL_MS` | `1000` | Intervalo de polling sin solicitudes superpuestas |
| `VITE_NETFORGE_REQUEST_TIMEOUT_MS` | `4000` | Timeout de cada solicitud REST |
| `VITE_USE_MOCK_DATA` | sin definir | Los fixtures requieren el valor explícito `true` |

Todas las variables `VITE_*` quedan incorporadas al bundle. No deben contener el token administrativo ni otro secreto. Para computadores distintos, configura hosts alcanzables desde el navegador y añade sus orígenes explícitos a `ServerConfig.cors_origins` y `AgentConfig.cors_origins`.

## Arquitectura

`src/lib/api/config.ts` resuelve las cuatro direcciones. `client.ts` combina timeout, `AbortSignal`, errores HTTP y validación de contratos. `types.ts` usa Zod para validar los DTOs que FastAPI entrega realmente. `server.ts` y `agent.ts` agrupan las consultas por backend. `src/services/api/adapter.ts` transforma DTOs en los view models existentes y mantiene los ciclos de polling y WebSocket.

El Server workspace combina `GET /health`, `GET /snapshot`, `GET /api/v1/metrics`, MAC, VLAN, faults, paused links y network conditions. El Agent workspace combina health, snapshot, nodes, frames, metrics y transfers; sus mutaciones de conexión, mensajes, multipart y descarga están encapsuladas en `agent-actions.ts`. Los valores `null`, como RTT sin muestras, permanecen `null` y aparecen como `Unavailable`.

El polling de ambos backends comienza cuando existe el primer suscriptor React, se detiene al retirar el último y omite un ciclo si la solicitud anterior sigue activa. El WebSocket del Agent valida cada evento, solicita un snapshot después de recibirlo y reconecta con backoff de 500 ms hasta 5 s. El polling REST permanece como respaldo y recupera snapshots después de una reconexión.

Los estados de Server REST, Agent REST, eventos Agent y conexión NFP son independientes. Una API inaccesible aparece como `error`. Un Agent REST disponible puede mostrar NFP `disconnected`. El último snapshot real puede permanecer visible durante un fallo y queda marcado por el estado de conectividad. La primera carga fallida muestra colecciones vacías, sin fixtures.

## Contratos auditados

OpenAPI y respuestas Uvicorn loopback confirmaron estas rutas de lectura.

- Server `GET /health`, `/nodes`, `/snapshot`, `/api/v1/mac-table`, `/api/v1/vlans`, `/api/v1/metrics`, `/api/v1/faults`, `/api/v1/paused-links` y `/api/v1/network-conditions`
- Agent `GET /api/v1/health`, `/api/v1/status`, `/api/v1/nodes`, `/api/v1/snapshot`, `/api/v1/frames`, `/api/v1/metrics`, `/api/v1/transfers` y `/api/v1/transmissions/{id}`
- Agent `WS /ws/v1/events`. FastAPI no incluye WebSockets en el documento OpenAPI

F09-B añade las mutaciones Server reales para MAC, VLAN, fault injection, pausa y condiciones. El token se solicita en Server Settings y permanece exclusivamente en memoria. Nunca debe definirse como variable `VITE_*`. F09-C conecta Connection, Messages, File Transfer, Frame Inspector y Agent Metrics. Consulta [Server Dashboard](server-dashboard.md) y [Agent Dashboard](agent-dashboard.md).

## Laboratorio local reproducible

Instala el backend editable y ejecuta cada bloque en un terminal distinto desde la raíz.

```sh
NETFORGE_ADMIN_TOKEN='local-development-token' PYTHONPATH=backend \
  .venv/bin/python -m uvicorn netforge.server.main:app --host 127.0.0.1 --port 8000
```

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py --node-id node-a \
  --virtual-mac 02:00:00:00:00:01 --data-dir /tmp/netforge-node-a --port 8001
```

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py --node-id node-b \
  --virtual-mac 02:00:00:00:00:02 --data-dir /tmp/netforge-node-b --port 8002
```

Conecta ambos Agents al Server.

```sh
curl -fsS -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:8001/api/v1/connect
curl -fsS -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:8002/api/v1/connect
```

```sh
cd frontend
cp .env.example .env.local
npm run dev -- --host 127.0.0.1 --port 5173
```

Abre `http://127.0.0.1:5173/server` y `http://127.0.0.1:5173/agent`. Para operar también la UI de B, inicia otra instancia Vite en 5174 con REST/eventos apuntando a 8002, como muestra [Agent Dashboard](agent-dashboard.md).

## Evidencia y límites

Las pruebas de navegador usan Chrome headless, dos Agents y transmisiones reales. Las capturas F09-A, F09-B y F09-C están en `docs/evidence/`. F09-C valida conexión, mensajería bidireccional, ARQ, upload/progreso/descarga, CRC y recuperación contra loopback.

F09-D1 añade `telemetry` al snapshot Server y endpoints de lectura separados, sin
modificar el frontend existente. Los esquemas de F09-A toleran esa propiedad adicional
y conservan compatibilidad. La visualización distribuida corresponde a un bloque
posterior; hasta entonces el contrato puede inspeccionarse por REST según
[telemetry.md](telemetry.md), sin presentar métricas remotas como observaciones del
Server.

F09-D3 integra esos contratos sin mezclar estado operativo e histórico. Server Metrics
consulta telemetría distribuida, transmisiones y transferencias reportadas; Historical
Data consulta las cinco familias SQLite con `limit`/`offset` (máximo 200), rango de
tiempo y filtros enviados al backend. Cada cambio cancela la solicitud anterior. Las
vistas Agent consultan sus historiales persistentes por separado y vuelven a validar
la descarga por UUID. El bloque de persistencia de `/api/v1/metrics` se presenta como
Healthy, Disabled, Degraded, Unavailable o Unknown sin sustituir errores por fixtures.

La prueba reproducible de navegador es `scripts/test_f09d3_observability.py`; usa dos
Agents, Uvicorn, Chrome headless y SQLite reales. Las capturas `f09-d3-*.png` quedan en
`docs/evidence/`.
