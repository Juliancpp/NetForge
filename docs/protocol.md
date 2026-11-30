# NFP v1.0 — NetForge Protocol Specification

## Estado y alcance

NFP es un protocolo experimental de aplicación para el laboratorio NetForge. Sus unidades binarias viajan como mensajes binarios WebSocket sobre TCP/IP y reproducen, de forma didáctica, aprendizaje MAC, VLAN lógica, CRC y Stop-and-Wait ARQ. No son tramas Ethernet físicas, no se emiten en la WLAN y no deben confundirse con una cabecera de capa 2 real.

La versión 1.0 define el wire format y las reglas de validación. F03 implementa el
codec puro, CRC, ACK y validación de mensajes de control; no implementa el servidor,
registro, switching, ARQ ni transporte WebSocket.

## Convenciones

- Todos los enteros multibyte usan network byte order (big endian).
- Una MAC virtual tiene 48 bits. NetForge asigna direcciones localmente administradas y unicast: el primer octeto debe tener los bits I/G=0 y U/L=1 (por ejemplo `02:4E:46:00:00:01`).
- `VLAN ID` válido: 1–4094. Los valores 0 y 4095 se rechazan en v1.0.
- El payload tiene de 0 a 1500 bytes. La trama total tiene de 28 a 1528 bytes.
- CRC32 significa el resultado sin signo de `zlib.crc32(header_and_payload) & 0xffffffff`, serializado como 4 bytes big endian. La entrada excluye el propio CRC.

## Trama binaria

El header fijo ocupa 24 bytes; el CRC añade 4 bytes. El overhead total es 28 bytes.

| Offset | Bytes | Field | Validación |
|---:|---:|---|---|
| 0 | 2 | Magic | ASCII `NF` (`4E 46`) |
| 2 | 1 | Version | `0x01` |
| 3 | 1 | Frame Type | valor asignado en la tabla siguiente |
| 4 | 6 | Destination MAC | MAC virtual unicast localmente administrada o destino broadcast futuro explícitamente reservado |
| 10 | 6 | Source MAC | MAC virtual unicast localmente administrada; debe coincidir con el nodo registrado |
| 16 | 2 | VLAN ID | 1–4094; debe coincidir con la VLAN asignada al origen |
| 18 | 4 | Sequence Number | entero sin signo por sesión y dirección de envío |
| 22 | 2 | Payload Length | 0–1500; debe igualar exactamente los bytes de payload recibidos |
| 24 | 0–1500 | Payload | bytes opacos al codec NFP |
| `24 + Payload Length` | 4 | CRC32 | CRC del rango `[0, 24 + Payload Length)` |

```
0                   1                   2                   3
0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-------------------------------+-------------------------------+
| Magic "NF"    | Ver | Type    | Destination MAC (6 bytes)     |
+-------------------------------+-------------------------------+
| Destination MAC (continued)   | Source MAC (6 bytes)          |
+-------------------------------+-------------------------------+
| Source MAC (continued)        | VLAN ID       | Sequence Number |
+-------------------------------+-------------------------------+
| Sequence Number (continued)   | Payload Length| Payload ...     |
+-------------------------------+-------------------------------+
| ... Payload                   | CRC32 (4 bytes)                |
+-------------------------------+-------------------------------+
```

Un receptor primero exige al menos 28 bytes, valida magic, versión, tipo y VLAN, lee `Payload Length`, y exige que `len(frame) == 28 + Payload Length`. Sólo entonces calcula y compara el CRC. Debe descartar sin entregar cualquier trama inválida y registrar una causa diagnóstica. No debe intentar recuperar longitudes ni versiones desconocidas.

### Ejemplo verificable

Una trama DATA de `NODE-A` hacia `NODE-B`, VLAN 10, secuencia 42 y payload ASCII `HELLO`:

```text
4E 46 01 01 02 4E 46 00 00 02 02 4E 46 00 00 01
00 0A 00 00 00 2A 00 05 48 45 4C 4C 4F 30 0D 76 27
```

Los primeros 29 bytes son header+payload. `zlib.crc32(bytes.fromhex("4e460101024e46000002024e46000001000a0000002a000548454c4c4f")) & 0xffffffff` produce `0x300D7627`; por tanto los cuatro últimos bytes son `30 0D 76 27`. Longitud total: 33 bytes.

## Tipos de trama

| Valor | Nombre | Semántica |
|---:|---|---|
| `0x01` | DATA | Mensaje de aplicación; su payload se entrega una vez al destinatario si pasa ARQ y switching. |
| `0x02` | ACK | Confirmación de una trama fiable; payload fijo de 24 bytes descrito abajo. Nunca se confirma con otro ACK. |
| `0x03` | FILE_START | UUID (16 B), longitud de nombre (u16), nombre UTF-8, tamaño (u64), tamaño de chunk (u16), cantidad de chunks (u32), SHA-256 (32 B). |
| `0x04` | FILE_CHUNK | UUID (16 B), índice desde cero (u32), datos (hasta 1480 B). |
| `0x05` | FILE_END | UUID (16 B), tamaño (u64), cantidad de chunks (u32), SHA-256 (32 B). |

Los valores restantes se reservan. Un tipo no reconocido es un error de validación y no genera ACK.

### Identidad inequívoca de ACK

El payload de un ACK tiene 24 bytes big endian:

| Offset de payload | Bytes | Campo |
|---:|---:|---|
| 0 | 16 | `Session ID` UUID binario de la sesión confirmada |
| 16 | 4 | `Acknowledged Sequence Number` |
| 20 | 1 | `Acknowledged Frame Type` |
| 21 | 3 | Reserved, todos cero |

El ACK invierte MAC origen/destino y conserva la VLAN de la trama confirmada. Un emisor acepta un ACK sólo si su `Session ID`, VLAN, MAC origen/destino invertidas, secuencia y tipo confirmado coinciden con una transmisión pendiente. Los ACK son tramas NFP con CRC propio, pero un ACK nunca genera otro ACK.

### Aclaración F03: contexto de sesión

El header fijo no contiene `Session ID`; por ello el codec no puede deducir a qué
sesión pertenece una trama sólo a partir de bytes. El servidor o agente debe asociar
el socket autenticado con la sesión creada por `HELLO`/`HELLO_ACK` y entregar ese UUID
externo a `build_ack_frame` y `validate_ack_frame`. Para facilitar trazabilidad, el
header del ACK repite la secuencia confirmada; el payload ACK sigue siendo la fuente
de correlación completa. Esta decisión no añade bytes ni altera el wire format.

## Plano de control WebSocket

Los mensajes de control son mensajes WebSocket **de texto** UTF-8 con un objeto JSON. Las tramas NFP son mensajes WebSocket **binarios** y no contienen JSON. Todo mensaje de texto requiere `type`, `request_id` (UUID de correlación) y `protocol_version: 1`; campos desconocidos se ignoran sólo si no alteran semántica, campos requeridos faltantes provocan `ERROR`.

| Tipo | Dirección | Campos requeridos | Respuesta y validación |
|---|---|---|---|
| `HELLO` | cliente → servidor | `node_id`, `virtual_mac`, `protocol_version` | Antes de cualquier binario. Valida formato/uniqueness; servidor asigna sesión y VLAN. |
| `HELLO_ACK` | servidor → cliente | `session_id`, `node_id`, `virtual_mac`, `vlan_id`, `heartbeat_interval_s`, `offline_timeout_s` | Éxito del registro. El cliente entra `online`. |
| `HEARTBEAT` | ambos sentidos | `session_id`, `node_id`, `sent_monotonic_ms` | Requiere identidad activa; actualiza liveness. Puede responder otro `HEARTBEAT` con el mismo `request_id`. |
| `NODE_LIST` | servidor → cliente | `session_id`, `nodes` | Snapshot autorizado de nodos online: id, MAC virtual, VLAN, estado; no sustituye la tabla MAC. |
| `CONTROL` | cliente → servidor o servidor → cliente | `session_id`, `action`, `target` | Sólo acciones autorizadas y documentadas; F02 no activa ninguna. |
| `ERROR` | servidor → cliente | `code`, `message`, `request_id` | Error estructurado; nunca incluye secretos ni stack traces. |

Estados del registro: `connected` (socket abierto, no registrado) → `registering` (HELLO recibido) → `online` (HELLO_ACK enviado) → `offline` (timeout/cierre) → `closed`. Binarios antes de `online` se descartan y ocasionan `ERROR` o cierre según política antiabuso.

## Identidad y reconexión

El servidor mantiene para cada sesión: `node_id` único, MAC virtual única, `session_id` UUID de 128 bits, VLAN asignada, IP observada en la conexión, último heartbeat monotónico y estado online/offline. La IP es metadato de transporte: no es identidad ni se usa para autorizar MAC/VLAN.

- Un `node_id` o MAC ya online se rechaza con `DUPLICATE_IDENTITY`; el servidor no expulsa una sesión sana para favorecer una conexión nueva.
- Tras cierre o timeout, la sesión pasa offline, se elimina del forwarding inmediato y sus MAC aprendidas se limpian. Una reconexión debe hacer HELLO y recibe un nuevo `session_id`.
- El servidor puede reservar una identidad por una ventana de gracia futura, pero v1.0 no promete recuperación de secuencias ni transferencias al reconectar.

## Switching lógico y VLAN

La tabla MAC se indexa por `(vlan_id, mac) -> {node_id, learned_at_monotonic, last_seen_monotonic}`. En cada trama binaria válida procedente de un origen online:

1. Verificar que MAC fuente y VLAN son exactamente las registradas para esa sesión.
2. Aprender/refrescar `(vlan, source_mac)` en el puerto lógico de entrada.
3. Si la MAC destino está aprendida en la misma VLAN y no corresponde al puerto de entrada, hacer unicast a ese puerto.
4. Si no está aprendida, flood únicamente a nodos online de la misma VLAN, excluyendo el puerto de entrada.
5. Nunca reenviar entre VLAN; destino registrado en otra VLAN produce descarte `VLAN_DROP`, no flooding.

Entradas expiran tras 300 s de inactividad. Al desconectar un nodo o reasignarle VLAN se eliminan sus entradas; reasignar VLAN también invalida cualquier trama pendiente de la asignación anterior.

## Stop-and-Wait ARQ

Se aplica a DATA y a los tres tipos FILE. Cada dirección de una sesión mantiene una secuencia de 32 bits; el espacio de secuencias se reinicia con una nueva sesión. Timers y RTT usan `time.monotonic_ns()` (o equivalente), nunca reloj de pared.

Valores iniciales configurables: ACK timeout 1000 ms, máximo 3 retransmisiones, heartbeat 5 s, offline timeout 15 s y MAC aging 300 s.

```
IDLE --send--> WAITING_ACK --valid ACK--> DELIVERED --> IDLE
                    | timeout
                    v
             RETRANSMITTING --send--> WAITING_ACK
                    | retries exhausted
                    v
                  FAILED --> IDLE
```

- Pérdida de DATA: expira el timer y se retransmite hasta el límite.
- Pérdida de ACK: el receptor detecta el duplicado, no vuelve a entregar payload y reenvía el mismo ACK.
- CRC incorrecto: el receptor descarta y no confirma; el emisor expira y retransmite.
- ACK tardío: se acepta sólo si aún identifica una operación pendiente; después de `FAILED` se descarta y registra como tardío.
- Duplicados se reconocen por `(session_id, source_mac, destination_mac, vlan, sequence, type)`. La recepción conserva una ventana mínima por sesión para no redeliver.
- RTT se mide desde el último envío de la copia que recibió el ACK y se marca como estimación de laboratorio; no es una medición de WLAN física.

## Fault injection

Las fallas son lógicas de NetForge, no pérdida física de WLAN. Se aplican en el servidor tras validar/identificar la sesión y antes de entregar o reenviar el mensaje WebSocket:

| Falla | Punto exacto | Efecto |
|---|---|---|
| Drop Next Frame | Antes de switching del siguiente frame elegible | No aprende ni reenvía; el emisor depende del timeout. |
| Corrupt Next Frame | Después de calcular CRC y serializar, antes de enviar al receptor | Cambia al menos un bit sin recalcular CRC. |
| Drop Next ACK | Después de que el receptor construye el ACK válido y antes de enviarlo | DATA queda entregado; el emisor retransmite y el receptor re-ACKea el duplicado. |
| Pause Link | Antes de toda entrega entre el par/VLAN objetivo | Cola o descarta según política futura; no simula desconexión TCP. |
| Restore Link | Antes de la etapa de entrega | Elimina la pausa lógica. |
| Latency / Jitter | Scheduler de entrega, después de switching | Demora lógica determinista/configurada. |
| Packet Loss | Antes de entrega, por decisión probabilística | Descarte lógico de frames o ACK según alcance configurado. |
| Bit Error Rate | Después de CRC, antes de entrega | Modifica bits con la tasa configurada; no recalcula CRC. |

F02 define estos puntos para reproducibilidad; no autoriza su implementación. Toda inyección debe registrar configuración, semilla aleatoria y momento monotónico para que un experimento pueda repetirse.

## API pública y ejemplos reproducibles (F03)

El paquete `netforge.protocol` exporta `NFPFrame`, `FrameType`, `encode_frame`,
`decode_frame`, `crc32`, `AckPayload`, `build_ack_frame`, `validate_ack_frame`,
`encode_control` y `decode_control`. `addressing` contiene conversiones de MAC
virtual y `exceptions` expone fallos específicos para datos no confiables.

Académicamente, `NFPFrame` modela solamente campos transmitidos, `codec` separa el
wire format de cualquier socket, `crc` protege integridad accidental sin aportar
autenticación, `ack` modela correlación confiable sin timers, y `control` valida el
JSON textual independiente de la trama binaria.

Ejecute el siguiente bloque desde `backend/` tras instalar el paquete editable. Usa
el código real de F03 para crear, serializar, leer, corromper y validar una trama,
y para crear un ACK válido:

```python
from uuid import UUID

from netforge.protocol import (
    CRCMismatchError,
    FrameType,
    NFPFrame,
    build_ack_frame,
    decode_frame,
    encode_frame,
    mac_to_bytes,
    validate_ack_frame,
)

session_id = UUID("12345678-1234-5678-1234-567812345678")
frame = NFPFrame(
    destination_mac=mac_to_bytes("02:4E:46:00:00:02"),
    source_mac=mac_to_bytes("02:4E:46:00:00:01"),
    vlan_id=10,
    sequence_number=42,
    payload=b"HELLO",
    frame_type=FrameType.DATA,
)

raw = encode_frame(frame)
print(raw.hex())
# 4e460101024e46000002024e46000001000a0000002a000548454c4c4f300d7627

decoded = decode_frame(raw)
assert decoded == frame

corrupted = bytearray(raw)
corrupted[24] ^= 0x01  # altera el primer byte de payload después de calcular el CRC
try:
    decode_frame(bytes(corrupted))
except CRCMismatchError:
    print("CRC corruption detected")

ack = build_ack_frame(frame, session_id)
assert validate_ack_frame(ack, frame, session_id).session_id == session_id
print(ack.payload.hex())
# 123456781234567812345678123456780000002a01000000
```

## F06: forwarding envelope servidor → Agent

Las tramas Agent → Server siguen siendo exactamente bytes NFP. Sólo el servidor puede
enviar al Agent el envelope binario siguiente; un Agent que intente enviarlo al Server
es rechazado. No reemplaza, ni modifica, el header, payload, CRC, MACs o secuencia NFP.

| Offset | Bytes | Campo |
|---:|---:|---|
| 0 | 2 | Magic ASCII `NE` (`4E 45`) |
| 2 | 1 | Version `0x01` |
| 3 | 16 | Origin Session UUID, bytes UUID canónicos |
| 19 | 28–1528 | Trama NFP original completa |

El envelope ocupa 47–1547 bytes. Su UUID lo toma el Server de la sesión WebSocket
autenticada de entrada, nunca de bytes proporcionados por el emisor. El Agent valida el
envelope y después ejecuta el decoder NFP normal, incluyendo CRC. No aporta autenticación
criptográfica propia. El receptor conserva ese UUID para una futura validación ACK.

## F06: switching y aislamiento VLAN implementados

La MAC table dinámica está separada del Node Registry. `HELLO` crea una sesión en el
registro, pero no aprende una MAC de switching. Sólo una trama NFP válida, cuya MAC
origen y VLAN coinciden con la sesión autenticada, aprende/refresca la clave
`(vlan_id, source_mac)`. Sus entradas expiran a los 300 s configurables y se eliminan
al desconectar, reasignar VLAN o limpiar administrativamente la tabla.

- Destino conocido en la misma VLAN: `FORWARD` a un único puerto lógico WebSocket.
- Destino desconocido: `FLOOD` a todos los puertos online de la VLAN, menos ingreso.
- Destino conocido en el mismo puerto: `FILTER`; no se reinyecta.
- Destino registrado en otra VLAN: `VLAN_DROP`, política adicional explícita del laboratorio.

Las VLAN administradas iniciales son 10, 20 y 30. No existe routing inter-VLAN ni
configuración física 802.1Q. La reasignación actualiza primero la autoridad del Server,
limpia MACs de la sesión y manda `CONTROL/VLAN_ASSIGN` autenticado por el socket al Agent.

## Límites y preguntas para revisión

- El formato de payload de `FILE_*`, autorización de `CONTROL`, política de backpressure y persistencia no forman parte de v1.0 todavía.
- La definición de broadcast/multicast virtual queda reservada; v1.0 sólo exige MAC unicast registradas.
- Antes de F03, los estudiantes deben aprobar el payload ACK de 24 bytes, el tratamiento de reconexión y si `FILE_*` comparte exactamente el mismo ARQ que DATA.

Los enteros de los tres payloads usan orden de red. Cada trama lleva el header NFP de 24 bytes y un CRC32 de 4 bytes sobre header y payload. Para un archivo vacío se intercambian FILE_START y FILE_END. El receptor verifica el SHA-256 de los bytes reconstruidos contra ambos digests antes de publicar y confirmar FILE_END.

## F09-D1: control `TELEMETRY`

`TELEMETRY` es JSON de control UTF-8 sobre el mismo WebSocket registrado. No es una
trama binaria NFP, no altera su header y no usa ARQ. El esquema v1 contiene sesión,
UUID de instancia del proceso, secuencia monotónica por sesión, timestamp UTC,
contadores locales y hasta 64 resúmenes de transmisiones y 64 de transferencias. La
validación es estricta y el mensaje completo no puede superar 256 KiB.

El Server deriva Node ID, MAC y VLAN del socket después de `HELLO`, comprueba la
sesión y rechaza secuencias repetidas o decrecientes. El reporte no contiene payloads,
nombres ni rutas de archivo. El contrato de campos, frescura y API está en
[telemetry.md](telemetry.md).
