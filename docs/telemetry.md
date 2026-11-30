# Telemetría distribuida Agent → Server (F09-D1)

Cada Agent conectado publica observaciones locales mediante mensajes de control JSON
`TELEMETRY` en el WebSocket NFP existente. No se modifica el header NFP, no se usa el
ARQ Stop-and-Wait para estos reportes y el Server no recibe payloads de aplicación ni
contenido de archivos.

## Contrato `TELEMETRY` v1

El mensaje usa `protocol_version: 1`, `schema_version: 1` y validación estricta: un
campo desconocido o un valor fuera de rango invalida el reporte completo.

```json
{
  "type": "TELEMETRY",
  "request_id": "bcad7291-0c0f-4d45-831a-c6be5384c35a",
  "protocol_version": 1,
  "schema_version": 1,
  "session_id": "314d37d7-664f-42c8-a608-d59a7c40be4e",
  "process_instance_id": "7a74c10e-42ce-4299-894d-c5d2d6536c30",
  "report_sequence": 12,
  "measurement_timestamp": "2026-11-28T20:00:00Z",
  "metrics": {
    "original_transmissions": 1,
    "total_attempts": 1,
    "successful_transport_sends": 1,
    "retransmissions": 0,
    "timeouts": 0,
    "acks_sent": 0,
    "acks_received": 1,
    "valid_acks": 1,
    "rejected_acks": 0,
    "duplicate_frames": 0,
    "crc_errors": 0,
    "delivered_transmissions": 1,
    "failed_transmissions": 0,
    "received_application_messages": 0,
    "payload_bytes_transmitted": 26,
    "payload_bytes_received": 0,
    "nfp_bytes_transmitted": 54,
    "nfp_bytes_received": 0,
    "rtt_sample_count": 1,
    "last_rtt_ms": 2.8,
    "average_rtt_ms": 2.8,
    "minimum_rtt_ms": 2.8,
    "maximum_rtt_ms": 2.8,
    "last_delivery_duration_ms": 2.8,
    "average_delivery_duration_ms": 2.8
  },
  "transmissions": [],
  "transfers": []
}
```

`measurement_timestamp` requiere zona horaria. Los contadores de `metrics` son
acumulativos durante la instancia del proceso Agent, no se reinician al reconectar.
`process_instance_id` distingue reinicios. `report_sequence` comienza en cero para
cada sesión WebSocket y debe aumentar estrictamente. RTT y duración se expresan en
milisegundos; tamaños, goodput y tasa NFP usan bytes y bytes por segundo. Una medida
que todavía no existe conserva `null`.

Cada resumen terminal de transmisión contiene UUID, sesión de origen, MACs, VLAN,
secuencia, tipo, estado `delivered`/`failed`, intentos, reintentos, RTT, duración y
motivo de fallo. Cada transferencia activa o terminal incluye UUID, dirección,
endpoints, VLAN, sesión, bytes/chunks reales, estado, reintentos, duración, goodput,
tasa NFP e integridad cuando puede determinarse. No incluye texto del mensaje,
filename, ruta ni bytes del archivo.

## Reporter y prioridad

`AgentConfig.telemetry_interval_s` vale 1 segundo por defecto. Hay exactamente una
tarea por conexión establecida. Se crea después de `HELLO_ACK`, reinicia su secuencia
al reconectar y se cancela en desconexión o shutdown. El reporter omite el período si
existe un ARQ pendiente o la escritura WebSocket está ocupada; no encola reportes
antiguos ni los retransmite. Todas las escrituras usan el mismo lock, de modo que un
reporte no se intercala con una trama, ACK o heartbeat. La telemetría es observación
de baja prioridad y no tiene confirmación propia.

## Identidad, sesión y confianza

El Server atribuye el reporte al `Node ID`, MAC, sesión y VLAN del socket registrado,
no a campos de identidad libres. Rechaza telemetría antes de `HELLO`, con sesión
distinta, emitida por una conexión reemplazada, con endpoints locales incompatibles,
malformada, duplicada u obsoleta. Esta vinculación socket-sesión evita atribuciones
accidentales, pero no es autenticación criptográfica ni prueba independiente de
entrega. Un ACK observado por el Server, un resultado terminal informado por el
emisor y la entrega de aplicación informada por el receptor son hechos distintos.

## Límites y frescura

| Límite | Valor predeterminado |
| --- | ---: |
| Intervalo del Agent | 1 s |
| Resúmenes de transmisión por reporte | 64 |
| Resúmenes de transferencia por reporte | 64 |
| Mensaje de control WebSocket | 256 KiB UTF-8 |
| Sesiones conservadas por el Server | 1024 |
| Umbral `STALE` | 3.5 s |

El registro guarda solamente el último reporte válido de cada sesión, acotado por
`telemetry_history_limit`. Sus estados son `AVAILABLE`, `STALE`, `OFFLINE` y
`NOT_REPORTED`. Un Agent online puede estar `STALE`; los valores antiguos siguen
visibles con su timestamp y edad y nunca se sustituyen por ceros. Los registros de
una sesión terminada permanecen `OFFLINE` hasta ser expulsados por el límite y nunca
se reasignan a una sesión nueva.

## API de lectura del Server

- `GET /api/v1/telemetry`: reportes por sesión, población, métricas observadas por el
  Server y agregación de reportes `AVAILABLE`.
- `GET /api/v1/telemetry/{node_id}`: reporte más reciente del nodo; 404 si no existe.
- `GET /api/v1/transmissions`: resúmenes recientes con nodo/sesión reportante.
- `GET /api/v1/transfers`: resúmenes recientes con nodo/sesión reportante.
- `GET /snapshot`: conserva su contrato anterior y añade la propiedad `telemetry`.

```sh
curl -fsS http://127.0.0.1:8000/api/v1/telemetry
curl -fsS http://127.0.0.1:8000/api/v1/telemetry/node-a
curl -fsS http://127.0.0.1:8000/api/v1/transmissions
curl -fsS http://127.0.0.1:8000/api/v1/transfers
```

La agregación suma contadores acumulativos únicamente de reportes `AVAILABLE`. El RTT
promedio se pondera por `rtt_sample_count`; mínimo y máximo conservan su semántica.
No se suman promedios. `completed_outgoing_payload_bytes` cuenta cada UUID completado
desde el lado emisor, evitando duplicar los bytes útiles de las observaciones entrante
y saliente. `server_observed_metrics` y `agent_reported_metrics` permanecen separados.

## Limitaciones

F09-D2 conserva muestras validadas y hace UPSERT de resúmenes terminales mediante
SQLite. El registro operativo de frescura sigue siendo sólo memoria y una muestra
histórica nunca vuelve a estado `AVAILABLE`. Consulta [persistence.md](persistence.md).
Los reportes no están firmados y un Agent comprometido puede mentir sobre sus
contadores. El Server no reconstruye ni almacena archivos. F09-D3 presenta los
reportes por sesión con su timestamp, edad y procedencia; `STALE` y `OFFLINE` nunca se
representan como métricas actuales ni se convierten en cero. El dashboard correlaciona
resultados por las claves de flujo disponibles y etiqueta como no correlacionable lo
que carece de identidad suficiente.
