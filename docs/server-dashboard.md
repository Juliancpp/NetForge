# Server Dashboard F09-B

The Server workspace is a browser client for the real FastAPI contracts. It does not emulate a switch locally and never falls back to fixtures unless the operator explicitly starts Vite with `VITE_USE_MOCK_DATA=true`.

## Connected views

| View | Real inputs and behavior |
| --- | --- |
| Overview and Topology | `/health`, `/snapshot`, `/nodes`, VLAN membership, paused flows and active conditions. The central Server is a logical NFP switch, not an access point or physical WLAN map. |
| Agents | Server registry fields only: node ID, virtual MAC, VLAN, session UUID, status and monotonic connection/heartbeat times. |
| MAC Table | `GET` and protected `DELETE /api/v1/mac-table`. Clearing learned entries never disconnects Agents. |
| VLAN Manager | `GET /api/v1/vlans` and protected `PUT /api/v1/nodes/{node_id}/vlan`. Only VLANs configured by the Server are offered. |
| Traffic and Logs | The bounded event list from `/snapshot`, with local filters. No synthetic payloads or duplicate polling inserts are generated. |
| Flow Inspector | Correlates observable events by ingress/session, MAC pair, VLAN, sequence and frame type. Forwarding is not presented as remote application delivery. |
| Fault Injection | Protected one-shot `drop_frame`, `drop_ack` and `corrupt_frame` rules via `/api/v1/faults`. Supported selectors are DATA, FILE_START, FILE_CHUNK and FILE_END. |
| Pause / Restore | Protected directed logical-flow operations via `/api/v1/paused-links`. There is no physical link shutdown and no undocumented restore-all control. |
| Network Conditions | Protected latency, jitter, packet-loss and BER replacement/deletion through `/api/v1/network-conditions`. BER is a per-bit probability, not a frame-corruption percentage. |
| Metrics | `/api/v1/metrics` and snapshot counters. Frame-rate history is a bounded browser-local series calculated from counter deltas and elapsed time. |

Transfer History muestra ahora los resúmenes Agent→Server entrantes y salientes por
UUID. Conserva ambos estados cuando difieren y nunca ofrece una descarga desde el
Server. **Historical Data** consulta Sessions, Network Events, Telemetry,
Transmissions y Transfers directamente en SQLite con filtros, rango temporal y
paginación estable. Las gráficas históricas usan muestras reales y mantienen nulos y
discontinuidades entre procesos.

Server Metrics distingue `Server observed` de `Agent reported`, muestra frescura
`AVAILABLE`, `STALE`, `OFFLINE` o `NOT_REPORTED`, y presenta la salud de persistencia.
Flow Inspector mantiene separada la evidencia del switch y los resultados terminales
reportados; la telemetría no se presenta como prueba criptográfica de entrega.

## Administrator token

Start the Server with a token that is not exposed through any `VITE_*` variable.

```sh
NETFORGE_ADMIN_TOKEN='replace-this-value' PYTHONPATH=backend \
  .venv/bin/python -m uvicorn netforge.server.main:app \
  --host 127.0.0.1 --port 8000
```

Open **Server → Settings**, enter the token explicitly and choose **Use for this UI session**. The value is held in a module variable in browser memory. It is not written to localStorage, sessionStorage, URLs, errors or logs. **Forget token** clears it. Protected calls send it only as `X-NetForge-Admin-Token`; FastAPI remains the authorization authority and returns HTTP 403 for missing or incorrect values.

Read-only views continue to work without a token. Mutation buttons disable while a request is active, surface actual HTTP/contract errors and refresh all related snapshots after success.

## Reproducible checks

After starting the Server, Agents A/B, Vite and a Chrome debugging target as described in [frontend integration](frontend-integration.md), run:

```sh
NETFORGE_F09_SERVER_PID="$server_pid" \
NETFORGE_F09_ADMIN_TOKEN='replace-this-value' \
PYTHONPATH=scripts .venv/bin/python scripts/test_f09b_server_dashboard.py
```

The script drives the UI in a real headless browser and covers topology/MAC learning and clear, VLAN isolation and restoration, ACK fault injection and cancellation, network conditions and directed pause/restore, authorization failures, Server outage and recovery. Evidence images are written to `docs/evidence/f09-b-*.png`.

## Observable limits

- Server event history, fault-rule history and the browser sample series are memory-only and bounded.
- Triggered one-shot rules remain visible because that is the backend contract. Only armed rules can be cancelled.
- Event-derived counts such as ACK drops apply to the current bounded event window, while dispatcher metrics are cumulative.
- RTT, CRC, retransmisiones y resultados remotos provienen de telemetría declarada por
  el Agent y se etiquetan como tales; no son observaciones directas del Server.
- Conditions affect logical NFP delivery above WebSockets. They do not measure or manipulate physical WLAN, TCP/IP or radio behavior.
