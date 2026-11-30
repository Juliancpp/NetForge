# NetForge Agent API — F06

The Agent API is a local adapter around `AgentEngine`. It listens only on the
configured loopback address (`127.0.0.1:8001` by default); the engine itself can be
used directly without FastAPI.

## Endpoints

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/v1/health` | Local API liveness. |
| GET | `/api/v1/status` | Identity, session, VLAN, connection state and real local counters. |
| GET | `/api/v1/nodes` | Cached node list obtained explicitly from Server `GET /nodes`. |
| GET | `/api/v1/snapshot` | Status plus bounded local event history. |
| GET | `/api/v1/frames` | Bounded metadata/hex history of sent and received frames. |
| POST | `/api/v1/connect` | Optional JSON `{"server_url":"ws://host:8000/ws"}`; registers through HELLO. |
| POST | `/api/v1/disconnect` | Voluntary close; disables automatic reconnect. |
| POST | `/api/v1/messages` | JSON `{"destination_mac":"02:...","content":"text"}`; sends one DATA frame. |
| WS | `/ws/v1/events` | Bounded local event stream; slow clients can lose old events rather than block the engine. |

`POST /messages` returns `409` when offline and `422` for an invalid MAC, empty
content, or UTF-8 payload above 1500 bytes. A successful response means only
`SENT_TO_SERVER`; it never claims recipient delivery.

## Connection states

`DISCONNECTED` → `CONNECTING` → `REGISTERING` → `ONLINE`. Unexpected transport loss
enters `RECONNECTING`, using capped exponential backoff. A voluntary disconnect stays
`DISCONNECTED`. A permanent registration rejection enters `ERROR` and does not retry.
Each successful reconnect acquires a new server-issued session UUID and resets the
per-session sequence counter.

## Server contract actually used

F06 uses WebSocket `/ws`, REST `/nodes`, `/health`, `/snapshot`, and protected Server
administration. F04 does not emit `NODE_LIST`; `GET /nodes` remains the explicit
fallback. F06 forwards valid frames, but a sender still records only `SENT_TO_SERVER`:
ARQ/end-to-end confirmation belongs to F07.

## Forwarded receive context

The Agent recognizes server-produced `NE` forwarding envelopes. It validates origin
session context, inner NFP CRC, destination MAC and VLAN. Flood copies addressed to
another MAC are filtered, not application delivery and never ACKed. Bounded received
message history preserves source/destination MAC, origin session UUID, sequence, VLAN,
frame metadata, bytes and UTF-8 text when decoding succeeds. Binary payloads remain
binary.

## Transferencias de archivos

La colección `/api/v1/transfers` acepta subidas multipart mediante POST y devuelve el historial local mediante GET. Añade `/{transfer_id}` para consultar el detalle y `/{transfer_id}/download` para descargar en el receptor. El snapshot incluye la colección `transfers`. El WebSocket local publica eventos `TRANSFER_*`. [Contrato, errores y ejemplos](file-transfer.md).

Las respuestas de historial, detalle, snapshot y los detalles de eventos terminales incluyen contadores y tasas por UUID. Los campos de rendimiento del emisor aparecen como null en el receptor. [Unidades y fórmulas](metrics.md#rendimiento-por-transferencia-f08).

## Historia persistente F09-D2

`GET /api/v1/history/transmissions` y `GET /api/v1/history/transfers` consultan SQLite
con `limit`, `offset`, rango temporal y filtros pertinentes. Permanecen separados del
snapshot operativo. `GET /api/v1/metrics` incluye el estado de la cola `persistence`.
Una transferencia entrante completada continúa disponible por su UUID después de
reiniciar si el archivo conserva tamaño y SHA-256. Consulta
[persistence.md](persistence.md).
