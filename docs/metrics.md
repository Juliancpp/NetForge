# NetForge F07.2C metrics

Agent counters are local observations. `original_transmissions` increments once when
an ARQ transmission is created; `total_attempts` increments for the original and each
retry; `successful_transport_sends` increments after WebSocket send returns;
`delivered_transmissions` increments only after a validated ACK. RTT samples are used
only when `retry_count == 0`; `delivery_duration_ms` spans first attempt to confirmation
and includes retries. Empty histories expose `null` timing values. Samples are bounded.

Server metrics count logical frames and egress copies separately. Agent CRC errors,
duplicate detection and RTT are not attributed to Server counters. No remote telemetry
control message is currently implemented.

Endpoints: Agent `GET /api/v1/metrics`, `/api/v1/snapshot`, `/api/v1/frames` and
`/api/v1/transmissions/{id}`; Server `GET /api/v1/metrics` and `/snapshot`.
These are logical laboratory measurements, not physical WLAN bitrate or latency.

## Rendimiento por transferencia F08

El emisor asocia el registro de transferencia con la trama pendiente de Stop-and-Wait. Las medidas se calculan localmente para el UUID, tanto en curso como al finalizar.

| Campo | Definición |
| --- | --- |
| total_bytes, total_chunks | Tamaño y fragmentación declarados en FILE_START. |
| confirmed_bytes, completed_chunks | Sumas de datos útiles y chunks únicos confirmados por ACK en el emisor, o escritos en el receptor. |
| original_frames | Primeros intentos de FILE_START, FILE_CHUNK y FILE_END. |
| transmission_attempts, retransmissions | Intentos originales más reintentos de escritura, y subconjunto de reintentos. |
| successful_transport_sends, nfp_bytes_sent | Escrituras completadas al WebSocket y suma de sus longitudes NFP serializadas, incluidas repeticiones. Una trama que el Server descarta después de la escritura sí cuenta. |
| duration_ms | Intervalo monotónico desde el primer intento de FILE_START hasta el ACK validado de FILE_END. Durante el envío se actualiza al consultar. Un fallo o cancelación congela el intervalo al terminar. |
| goodput_bytes_per_second | confirmed_bytes dividido por duration_ms / 1000 (denominador en segundos). |
| nfp_bytes_per_second | nfp_bytes_sent dividido por duration_ms / 1000. |

Los contadores del emisor parten de cero. Las duraciones y tasas valen null antes del primer intento o cuando el intervalo carece de duración positiva. Los campos exclusivos del emisor valen null en registros entrantes. Los timestamps de presentación siguen en UTC. La medición deja fuera la preparación del archivo, la subida HTTP, los ACK remotos, el envelope de reenvío y las cabeceras WebSocket, TCP/IP y WLAN. Un fallo conserva el estado terminal y la cantidad realmente confirmada.

## Métricas distribuidas F09-D1

Los contadores del Agent se reportan como acumulativos de la instancia del proceso;
`process_instance_id` permite reconocer un reinicio y `session_id` una reconexión.
El Server sólo agrega snapshots `AVAILABLE`, por lo que un dato `STALE`, `OFFLINE` o
`NOT_REPORTED` no se convierte en cero ni entra en la población disponible.

Las sumas incluyen los contadores enteros disponibles. El RTT global usa
`sum(agent_average_rtt * agent_sample_count) / sum(sample_count)`, no un promedio
simple de promedios; mínimo y máximo se calculan sobre Agents con muestras. Los bytes
útiles de archivos completados se deduplican por UUID y se toman sólo del resumen
`outgoing`. Las observaciones del dispatcher permanecen en `server_observed_metrics`
y los reportes en `agent_reported_metrics`; un evento de forwarding no demuestra
entrega de aplicación. Unidades y campos nullable se detallan en
[telemetry.md](telemetry.md).

## Observabilidad de persistencia F09-D2

`GET /api/v1/metrics` expone `persistence.enabled`, `available`, profundidad y
capacidad de cola, registros escritos/descartados, errores y último write exitoso.
Estos contadores pertenecen al proceso actual. Un drop o error significa que el dato
afectado no quedó garantizado. Los registros restaurados como historia no incrementan
de nuevo las métricas operativas.
