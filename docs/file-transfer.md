# Transferencias entre Agents

Con dos Agents conectados al mismo Server y VLAN, usa la URL del emisor para subir y la del receptor para descargar. Sustituye la MAC por la del receptor, disponible en su `GET /api/v1/status`. Este ejemplo utiliza curl, jq y un archivo local llamado `example.bin`.

```sh
A=http://127.0.0.1:8001
B=http://127.0.0.1:8002
MAC=02:00:00:00:00:02
ID=$(curl --fail-with-body -sS -F "destination_mac=$MAC" \
  -F 'file=@example.bin' "$A/api/v1/transfers" | jq -er .transfer_id)
curl -fsS "$A/api/v1/transfers/$ID"
curl -fsS "$B/api/v1/transfers"
# Ejecutar cuando el receptor indique COMPLETED.
curl -fS "$B/api/v1/transfers/$ID/download" -o example.received.bin
sha256sum example.bin example.received.bin
```

| Método y recurso bajo /api/v1 | Respuesta |
| --- | --- |
| POST /transfers | Multipart con un archivo `file` y un campo `destination_mac`. HTTP 202 con `transfer_id`, `status`, `filename` y `total_bytes` una vez preparado el archivo. |
| GET /transfers | HTTP 200 con `{"transfers":[...]}` por creación descendente. |
| GET /transfers/{id} | HTTP 200 con el registro local del UUID. |
| GET /transfers/{id}/download | HTTP 200 con bytes, Content-Length y Content-Disposition de adjunto. Requiere una recepción publicada, con su archivo regular original disponible. |
| GET /snapshot | Incluye los mismos registros en `transfers`. |

Cada registro contiene dirección, nombre, nodos y MAC, VLAN, UUID de sesión del emisor, tamaño, chunks totales, bytes confirmados, chunks completados, porcentaje, estado, marcas UTC de creación/inicio/término, motivo de fallo y elegibilidad para descarga. El nombre del nodo de origen puede ser nulo mientras se resuelve su sesión en el registro del Server. Una eliminación externa puede producir 404 al descargar.

### Estados y eventos

`PENDING` indica admisión y `STARTING` inicio. En `TRANSFERRING` el emisor cuenta bytes de chunks con ACK válido y el receptor cuenta bytes únicos escritos. El porcentaje se calcula sobre el tamaño declarado. Un archivo vacío pasa de 0 a 100 al completarse.

En `VERIFYING` el receptor comprueba SHA-256 y publica el archivo de forma exclusiva. El emisor espera el ACK de FILE_END. Ambos pueden indicar 100 % de bytes antes de llegar a `COMPLETED`. Si el ACK final se pierde permanentemente, el receptor puede quedar en `COMPLETED` y el emisor en `FAILED`. `CANCELLED` indica cancelación local de la tarea saliente.

El WebSocket local `/ws/v1/events` publica TRANSFER_CREATED, TRANSFER_STARTED, TRANSFER_PROGRESS, TRANSFER_VERIFYING, TRANSFER_COMPLETED, TRANSFER_FAILED y TRANSFER_CANCELLED. Los detalles incluyen el UUID, dirección, estado, bytes y chunks. El progreso se emite como máximo diez veces por segundo por transferencia. Las transiciones terminales se emiten inmediatamente. Tras una desconexión del cliente, el historial local permite recuperar el estado.

### Capacidad y almacenamiento

Un Agent reserva una sola salida desde la lectura HTTP hasta la limpieza. Otras subidas y mensajes reciben 409 mientras la salida está reservada. Una trama pendiente de ACK también impide aceptar una subida. El destino debe estar registrado, conectado y en la VLAN del emisor. La recepción de otras transferencias puede continuar.

`AgentConfig.max_transfer_bytes` vale 10 MiB por defecto. La petición multipart admite hasta 64 KiB adicionales de encapsulación. Se comprueban el volumen leído y el espacio libre. Se requieren nombres visibles de un solo componente, hasta 255 bytes UTF-8. El historial en memoria admite 128 registros por defecto (`transfer_history_size`) y expulsa el terminal más antiguo cuando necesita espacio.

Con la configuración por defecto, los archivos del Agent viven bajo `~/.local/share/netforge/<MAC>/`. Para una instancia personalizada, configura un `data_dir` privado fuera del repositorio. La subida usa un temporal bajo `uploads/`. El receptor construye un parcial exclusivo bajo `received/` y publica el nombre definitivo después de verificarlo. Una colisión conserva el archivo anterior. El cierre limpia los temporales activos. Las recepciones abandonadas expiran por inactividad tras el mayor de 30 segundos y el intervalo ACK multiplicado por el número de retransmisiones más dos. Los archivos publicados permanecen en disco después de expirar el historial. F09-D2 restaura el historial terminal y los UUID descargables desde SQLite.

| HTTP | Causa |
| --- | --- |
| 404 | UUID desconocido o archivo publicado ausente, sustituido o inaccesible. |
| 409 | Agent desconectado, ocupado, sesión cambiada, historial lleno de operaciones activas o descarga incompatible con dirección/estado. |
| 413 | Tamaño del archivo o cuerpo excesivo. |
| 415 / 422 | Tipo de contenido incompatible / formulario, nombre o destino inválido. |
| 503 / 507 | Registro de nodos inaccesible / almacenamiento de subida insuficiente o inaccesible. |

Los fallos posteriores al 202 se consultan en el registro. La política de recepción de cada extremo puede diferir. El Server sólo reenvía las tramas.

### Cuotas y recuperación

Por defecto cada Agent admite cuatro recepciones simultáneas (`max_incoming_transfers`) y 128 MiB lógicos para archivos recibidos (`max_received_bytes`). Se reserva el tamaño completo al admitir FILE_START y se conserva esa cuota al publicar. Un archivo vacío consume una unidad. La salida añade hasta un archivo temporal de 10 MiB, además del spool multipart transitorio durante la subida. Los metadatos del sistema de archivos también consumen espacio físico. El rechazo en el receptor deja la trama sin confirmar y el emisor puede agotar sus reintentos.

Un directorio de transferencias pertenece a un solo proceso Agent en Linux. Al volver a abrirlo, el Agent elimina parciales UUID y directorios temporales de subida de su espacio privado y recalcula la ocupación a partir de los archivos conservados. Para recuperar cuota de publicados, el operador puede archivarlos con el Agent detenido. Las transferencias terminales se restauran desde SQLite; una descarga recuperada revalida ruta, tamaño y SHA-256. Las colisiones de nombre preservan el archivo existente.

| Situación | Resultado |
| --- | --- |
| Desconexión o cierre ordenado | El Agent cancela el envío activo y limpia sus temporales. Las recepciones parciales locales terminan en FAILED. |
| Cambio de VLAN | Se invalidan las recepciones parciales locales y la trama pendiente. Cada nueva trama del envío comprueba su VLAN y sesión originales. |
| Agotamiento de reintentos | El emisor registra FAILED, conserva el progreso confirmado y libera la salida. El receptor limpia el parcial por inactividad. |
| SHA-256 incorrecto | El receptor marca FAILED, retira el parcial y omite el ACK final. |
| Terminación abrupta | El SO libera el bloqueo. La siguiente apertura del almacenamiento limpia los temporales de la instancia anterior. |

`receive_idle_timeout_s` admite un intervalo positivo. Si se omite, se usa el máximo de 30 s y `ack_timeout_s * (max_retransmissions + 2)`. El detalle, historial, snapshot y eventos terminales exponen los mismos campos de rendimiento. [Contrato de métricas](metrics.md#rendimiento-por-transferencia-f08).

Las transferencias no terminales encontradas al reiniciar pasan a `FAILED`; no se
restauran ACK pendientes ni se reanudan archivos. SQLite guarda SHA-256 y referencia
relativa, nunca bytes binarios. Si el archivo publicado falta o cambia, la descarga
devuelve 404 y pierde elegibilidad. La retención del registro no elimina el archivo.
[Contrato de persistencia](persistence.md).
