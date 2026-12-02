# Browser Agent: protocolo y motor TypeScript (F09-W1/W2)

## Alcance

NetForge conserva los Native Agents Python y añade un Browser Agent ejecutado
directamente en el navegador. La biblioteca binaria vive en
`frontend/src/lib/nfp/`; el motor independiente de React vive en
`frontend/src/lib/browser-agent/`. Ambos usan APIs web y no incorporan `Buffer` ni
APIs de Node al bundle.

La validación de bytes no usa `instanceof Uint8Array`, porque Vitest/jsdom y los
navegadores pueden entregar typed arrays creados por otro realm. Se exige una vista
real reconocida por `ArrayBuffer.isView` cuya marca interna sea exactamente
`Uint8Array`. Esto admite subarrays sin copiar ni perder `byteOffset` o `byteLength`,
pero rechaza `DataView`, `Uint8ClampedArray`, otros typed arrays, arrays ordinarios y
objetos que sólo imitan `Symbol.toStringTag`.

F09-W1 implementa codecs y validación. F09-W2 implementa conexión, sesión,
heartbeat, descubrimiento REST, DATA, Stop-and-Wait, recepción, métricas y
TELEMETRY v1. El harness de W2 es únicamente una superficie de aceptación; no es la
interfaz Join ni el Classroom Dashboard.

La implementación Python de `backend/netforge/protocol/` sigue siendo la referencia
del wire format. No se creó una versión nueva del protocolo ni se cambió el header.

## Módulos

| Módulo | Responsabilidad |
|---|---|
| `constants.ts` | Magic, versión, tamaños, límites y tipos de trama. |
| `types.ts` | Representaciones tipadas de tramas y payloads. |
| `bytes.ts` | Validación estricta de `Uint8Array` entre realms. |
| `addressing.ts` | Conversión y validación de MAC virtual. |
| `identity.ts` | UUID binario/canónico y generación de identidad. |
| `crc.ts` | CRC32 IEEE compatible con `zlib.crc32`. |
| `codec.ts` | Codificación y decodificación de la trama NFP. |
| `ack.ts` | Payload ACK, construcción y validación contextual. |
| `envelope.ts` | Envelope `NE` Server→Agent. |
| `control.ts` | Validación Zod de control JSON. |
| `file-transfer.ts` | Payloads FILE_START, FILE_CHUNK y FILE_END. |
| `errors.ts` | Errores específicos de validación. |
| `index.ts` | API pública de la biblioteca. |

## Trama NFP v1

Todos los enteros multibyte usan network byte order (big endian).

| Offset | Tamaño | Campo |
|---:|---:|---|
| 0 | 2 | Magic ASCII `NF` |
| 2 | 1 | Versión `1` |
| 3 | 1 | Tipo: DATA=1, ACK=2, FILE_START=3, FILE_CHUNK=4, FILE_END=5 |
| 4 | 6 | MAC destino |
| 10 | 6 | MAC origen |
| 16 | 2 | VLAN 1–4094 |
| 18 | 4 | Secuencia unsigned de 32 bits |
| 22 | 2 | Longitud del payload, 0–1500 |
| 24 | 0–1500 | Payload |
| variable | 4 | CRC32 de header + payload |

El header ocupa 24 bytes, el CRC 4 bytes y una trama completa 28–1528 bytes.
`decodeFrame` valida límites, magic, versión, tipo y longitud anunciada antes del
CRC, y después aplica las validaciones semánticas de MAC y VLAN del modelo Python.
Las MAC de NFP v1 deben ser unicast y localmente administradas.

CRC32 usa el polinomio reflejado IEEE y produce el mismo unsigned de 32 bits que
`zlib.crc32(data) & 0xffffffff`. Se serializa big endian. El vector estándar
`123456789` es `CBF43926`; el vector DATA oficial de NetForge termina en
`300D7627`.

## ACK y sesión

El payload ACK ocupa 24 bytes:

| Offset | Tamaño | Campo |
|---:|---:|---|
| 0 | 16 | UUID binario de sesión |
| 16 | 4 | Secuencia confirmada |
| 20 | 1 | Tipo confirmado |
| 21 | 3 | Reservado, siempre cero |

`buildAckFrame` invierte las MAC, conserva VLAN y secuencia y nunca permite ACK de
ACK. `validateAckFrame` necesita la trama pendiente y el UUID de sesión externo. La
biblioteca no crea timers ni implementa ARQ en W1.

## Envelope de forwarding

El Server no entrega una trama NFP desnuda al Agent. La envuelve como:

| Offset | Tamaño | Campo |
|---:|---:|---|
| 0 | 2 | Magic ASCII `NE` |
| 2 | 1 | Versión `1` |
| 3 | 16 | UUID de la sesión de origen |
| 19 | 28–1528 | Trama NFP original, sin modificar |

El envelope mide 47–1547 bytes. Primero se decodifica `NE`; después el contenido se
entrega al codec NFP normal. El UUID de origen es contexto para deduplicación y ACK,
no autenticación criptográfica.

## Control JSON

`control.ts` valida en runtime mediante Zod los modelos implementados por Python:

- `HELLO`
- `HELLO_ACK`
- `HEARTBEAT`
- `NODE_LIST`
- `CONTROL`
- `ERROR`
- `TELEMETRY` schema version 1

Todos requieren `type`, UUID `request_id` y `protocol_version: 1`. Al igual que
Pydantic, los mensajes ordinarios ignoran campos adicionales; TELEMETRY y sus
modelos anidados los rechazan. La telemetría conserva `null` para mediciones no
disponibles y limita transmisiones y transferencias a 64 por reporte.

Aunque `NODE_LIST` forma parte del modelo histórico, el Server actual no lo difunde
automáticamente. El descubrimiento operativo existente usa REST. Un Browser Engine
futuro deberá respetar ese contrato y no esperar un `NODE_LIST` espontáneo.

JavaScript no representa todos los enteros unsigned de 64 bits exactamente como
`number`. Los contadores JSON, incluida la secuencia de telemetría emitida por un
navegador, se restringen a enteros seguros (`Number.MAX_SAFE_INTEGER`). Los tamaños
binarios u64 de archivos se representan como `bigint` y se codifican sin pérdida.

## Payloads de archivo

### FILE_START

`UUID(16) + name_length(u16) + filename(UTF-8) + total_size(u64) +
chunk_size(u16) + total_chunks(u32) + SHA-256(32)`.

El nombre ocupa 1–255 bytes UTF-8 y no admite `/` ni `\`. `chunk_size` está entre 1
y 1480. El tamaño usa `bigint` para conservar todos los bits del u64.

### FILE_CHUNK

`UUID(16) + chunk_index(u32) + data(0–1480)`.

### FILE_END

`UUID(16) + total_size(u64) + total_chunks(u32) + SHA-256(32)`, exactamente 60
bytes.

Estos codecs no leen archivos, no calculan SHA-256 y no administran transferencias.
El Browser Engine futuro deberá aplicar sus propias cuotas, publicación segura y
política de almacenamiento sin enviar contenido al Server.

## Identidad en navegador

`generateUuid` implementa UUIDv4 y `generateVirtualMac` fija I/G=0 y U/L=1. Ambas
funciones obtienen entropía con `crypto.getRandomValues`. No dependen de
`crypto.randomUUID` ni `crypto.subtle`, que tienen restricciones adicionales de
secure context.

`getRandomValues` es la alternativa necesaria para el laboratorio servido por HTTP
desde una IP privada. Si el navegador no expone una fuente criptográfica, las
funciones fallan explícitamente; nunca degradan a `Math.random`. Para un entorno que
salga del laboratorio se recomienda HTTPS/WSS. La persistencia futura de identidad
queda preparada mediante `IdentityStore`; W2 mantiene por defecto una identidad por
instancia en memoria. Cada pestaña recibe sufijos UUID y MAC aleatorias distintas.

## Motor Browser Agent (F09-W2)

El motor no importa React, no abre sockets durante imports y puede construirse sólo
en el runtime del navegador. Sus módulos separan conexión, identidad, sesión,
fiabilidad, recepción, mensajes, métricas, telemetría y descubrimiento. La API
pública principal es:

| Módulo | Responsabilidad |
|---|---|
| `engine.ts` | Orquestación pública, lifecycle y snapshots. |
| `connection.ts` | URLs, WebSocket inyectable, scheduler y límites. |
| `identity.ts` | Identidad por instancia y hook de persistencia futura. |
| `session.ts` | Estado explícito de conexión y sesión. |
| `reliability.ts` | Slot Stop-and-Wait, timeout, ACK y terminales. |
| `receiver.ts` | Envelope, CRC/NFP, filtrado, deduplicación y re-ACK. |
| `messaging.ts` | DATA y límite UTF-8. |
| `metrics.ts` | Contadores y muestras temporales acotadas. |
| `telemetry.ts` | Reporte TELEMETRY v1 sin contenido privado. |
| `discovery.ts` | Polling cancelable de `GET /nodes`. |
| `types.ts` / `index.ts` | Contratos públicos y exports. |

```ts
const agent = new BrowserAgentEngine(identity, {
  serverWebSocketUrl: "ws://192.168.1.10:8000/ws",
  serverRestUrl: "http://192.168.1.10:8000",
});

await agent.connect();
const unsubscribe = agent.subscribe((snapshot, event) => {
  // Adaptar a UI sin convertir el motor en estado React.
});
agent.sendMessage("02:4E:46:00:00:01", "hello");
const snapshot = agent.getSnapshot();
await agent.disconnect();
unsubscribe();
await agent.dispose();
```

`connect()` resuelve después de un `HELLO_ACK` correlacionado y validado. Las
transiciones son `DISCONNECTED`, `CONNECTING`, `HANDSHAKING`, `CONNECTED` y
`RECONNECTING`. La identidad de instancia permanece durante una reconexión, pero el
Server asigna un UUID de sesión nuevo. DATA no puede salir antes del handshake.
Callbacks de sockets anteriores se ignoran mediante una generación de conexión.

El heartbeat usa el intervalo devuelto por el Server. Sólo existe un timer por
sesión. Al recuperar visibilidad, el motor envía un heartbeat inmediato y refresca
peers; esto reduce el efecto del throttling, pero no promete actividad permanente
cuando una pestaña está suspendida. El cierre de transporte cancela timers,
descubrimiento, telemetría y la transmisión pendiente antes de programar backoff
exponencial acotado (1–15 segundos por defecto).

### Descubrimiento

Los peers proceden de `GET /nodes` del Server, no de un Agent REST ni de un
`NODE_LIST` supuesto. El polling predeterminado es de un segundo, no superpone
solicitudes, usa `AbortController`, descarta respuestas de generaciones antiguas y
excluye la sesión local. URL REST y URL NFP WebSocket son configuraciones distintas.
El `fetch` nativo se enlaza al objeto global del navegador para conservar su receiver
Web IDL. Cada snapshot expone `peerDiscovery` con estado, URL efectiva, último error
y tiempo monotónico del último resultado válido; un fallo REST/CORS no se representa
como una lista vacía indistinguible de una red sin peers.
Cuando sólo se da `ws://host:port/ws`, la URL REST se deriva como
`http://host:port`; para despliegues con proxy o puertos distintos debe indicarse
explícitamente.

### Stop-and-Wait y recepción

Existe como máximo una trama DATA saliente pendiente. El primer intento y cada
retransmisión usan una copia exacta de los mismos bytes NFP. Timeout de ACK y máximo
de retransmisiones son 1 segundo y 3, iguales a los defaults Native. Los estados
observables son `WAITING_ACK`, `RETRANSMITTING`, `DELIVERED` y `FAILED`; cada terminal
se registra una sola vez.

Un ACK sólo completa la transmisión si coinciden:

- sesión origen del envelope con la sesión actual del peer destino;
- MAC origen y destino;
- VLAN;
- secuencia y tipo confirmado;
- UUID del payload ACK con la sesión de origen de la transmisión pendiente.

ACK tardío, ambiguo, de otra sesión o de otra dirección se rechaza. El RTT sólo se
publica cuando no hubo retransmisión; la duración total sí se conserva. La salida de
ACK de recepción es independiente del slot DATA saliente, por lo que dos Agents
pueden enviar simultáneamente sin deadlock.

La deduplicación usa sesión origen, MAC origen, VLAN, secuencia y tipo. Un DATA
duplicado se confirma otra vez, pero no se entrega dos veces a la aplicación. CRC,
destino y VLAN se validan antes de confirmar. FILE_START, FILE_CHUNK y FILE_END se
rechazan sin ACK en W2: confirmar una operación que el motor todavía no puede
publicar sería incorrecto.

Los mensajes se validan por bytes UTF-8 y no por caracteres JavaScript. El máximo
predeterminado es 1500 bytes. Los mensajes recibidos conservan los bytes y exponen
texto sólo cuando el payload es UTF-8 válido.

### Métricas y TELEMETRY

Duraciones y RTT usan `performance.now()`. Los contadores separan frames originales,
intentos, writes WebSocket exitosos, retransmisiones, timeouts, ACK válidos y
rechazados, CRC, duplicados, filtrado, entregas y bytes. Los historiales y muestras
son acotados. `successful_transport_sends` significa aceptación por
`WebSocket.send`; no significa entrega NFP.

Cada segundo, y únicamente con una sesión activa, se emite TELEMETRY v1 con
`process_instance_id`, secuencia de reporte, métricas acumulativas y hasta 64
transmisiones terminales recientes. No contiene texto, payloads ni rutas. Para no
competir con Stop-and-Wait, un reporte se omite si existe DATA pendiente o si
`bufferedAmount` supera la cuota; no se acumulan reportes atrasados.
Los contadores pertenecen a la instancia de motor y continúan tras reconectar; la
secuencia del reporte vuelve a cero para cada sesión nueva. El Server puede separar
reinicios mediante `process_instance_id` y sesiones mediante `session_id`.

### Lifecycle y límites

Los defaults relevantes son:

| Recurso | Límite |
|---|---:|
| Eventos locales | 500 |
| Transmisiones terminales | 128 |
| Mensajes recibidos | 128 |
| Claves de deduplicación | 1024 |
| Muestras temporales | 300 |
| Transmisiones por TELEMETRY | 64 |
| `bufferedAmount` admitido | 1 MiB |

`disconnect()` y `dispose()` son idempotentes. Cancelan registro, heartbeat,
polling, telemetría, backoff y timeout ACK, cierran el socket y terminan una
transmisión pendiente como fallida. `pagehide` dispone el harness. El motor no crea
colas ilimitadas ni reanuda operaciones de otra sesión.

### HTTP en la LAN

W2 funciona desde una página HTTP en una IP privada porque identidad y UUID usan
`crypto.getRandomValues`, no `randomUUID` ni `subtle`. En el Server se deben declarar
exactamente los orígenes REST permitidos, por ejemplo
`http://192.168.1.20:5173`; no se debe usar `*`. El endpoint WebSocket actual acepta
el handshake de navegador sin una allowlist de `Origin`. Eso permite interoperar
con el Server existente, pero no constituye autenticación y debe tratarse como una
limitación de seguridad del laboratorio. Para una red no controlada se requiere
HTTPS/WSS y una política explícita de Origin/autenticación.

El navegador no puede descubrir la MAC física, SSID ni hardware. La MAC mostrada es
virtual y localmente administrada.

## Interoperabilidad reproducible

Los vectores se generan desde Python y no se mantienen como resultados ficticios en
el repositorio:

1. `scripts/generate_nfp_vectors.py` serializa DATA, ACK, FILE_START, FILE_CHUNK,
   FILE_END, envelope, CRC y frames inválidos con el codec de referencia.
2. `nfp-interop.test.ts` decodifica esos bytes, comprueba campos y los vuelve a
   codificar byte a byte. Si se define una salida, escribe vectores codificados por
   TypeScript.
3. `scripts/verify_nfp_vectors.py` decodifica la salida TypeScript con Python y
   comprueba sus payloads especializados, envelope y CRC.

Desde la raíz del repositorio, usando el entorno virtual existente:

```bash
PYTHONPATH=backend .venv/bin/python scripts/generate_nfp_vectors.py /tmp/netforge-nfp-python.json

cd frontend
NETFORGE_NFP_PYTHON_VECTORS=/tmp/netforge-nfp-python.json \
NETFORGE_NFP_TS_VECTORS=/tmp/netforge-nfp-typescript.json \
npm test -- src/test/nfp.test.ts src/test/nfp-interop.test.ts
cd ..

PYTHONPATH=backend .venv/bin/python scripts/verify_nfp_vectors.py /tmp/netforge-nfp-typescript.json
```

Comprobaciones frontend adicionales:

```bash
cd frontend
npx tsc --noEmit
npm run build
```

Pruebas unitarias deterministas del motor (WebSocket inyectado y scheduler
controlado):

```bash
cd frontend
npm test -- src/test/browser-agent.test.ts
```

Aceptación real aislada con Server Python, Native Agent, Vite y Chrome headless:

```bash
PYTHONPATH=backend .venv/bin/python scripts/run_f09w2_acceptance.py
```

El launcher sirve el harness con `vite.browser-agent.config.ts`, una configuración
MPA mínima e independiente. La aplicación TanStack Start conserva su
`vite.config.ts`; así Nitro no intercepta `browser-agent-harness.html` ni altera las
rutas del dashboard principal.

Para conservar SQLite, perfil Chrome y demás archivos del laboratorio junto a la
evidencia, se pueden elegir directorios vacíos explícitos:

```bash
PYTHONPATH=backend .venv/bin/python scripts/run_f09w2_acceptance.py \
  --evidence-dir .netforge-evidence/f09w2/manual \
  --lab-dir /tmp/netforge-f09w2-lab \
  --keep-lab-data
```

El runner comprueba Browser→Native, Native→Browser, Browser→Browser, pérdida de ACK,
corrupción CRC, aislamiento/restauración VLAN, telemetría visible en Server y nueva
sesión tras reconectar. Produce `results.json`, `report.md`, capturas, snapshots,
telemetría y logs bajo el directorio de evidencia. Esos resultados sólo existen
después de ejecutar el comando; el repositorio no contiene mediciones ficticias.
Si Vite o el módulo del harness no arrancan, esos dos reportes también se generan:
registran el startup como `FAIL`, los ocho escenarios como `NOT_RUN`, el estado del
proceso, la respuesta HTTP acotada, el final del log y los errores seguros capturados
por Chrome.

La prueba cruzada se omite intencionalmente si
`NETFORGE_NFP_PYTHON_VECTORS` no está definido; así la suite ordinaria no confunde
un fixture ausente con un resultado de interoperabilidad. Para validar W1 se debe
ejecutar la secuencia completa anterior.

## Limitaciones pendientes

La integración Classroom añade `/join`, tickets de admisión ligados a identidad y
metadata HELLO opcional. Consulta [Classroom Edition](classroom.md). Esto no cambia el
header NFP ni convierte Origin en autenticación.

- El harness no es la UI Join ni el Classroom Dashboard.
- FILE cuenta con codecs W1, pero W2 no implementa hashing, transferencia completa
  ni almacenamiento del navegador; sus frames se descartan sin ACK.
- La identidad no se persiste por defecto y una recarga crea otra instancia. El hook
  `IdentityStore` queda listo para una política posterior.
- No hay garantía de heartbeat durante suspensión prolongada de pestañas.
- El Server actual no autentica criptográficamente Browser Agents; en modo
  predeterminado (`classroom_enabled=false`) tampoco aplica una allowlist de `Origin`
  WebSocket (en Classroom Edition sí se exige allowlist de `Origin` y ticket de
  admisión de un solo uso).
- No hay soporte de ejecución offline ni Service Worker.
- El JSON no puede expresar contadores por encima de `Number.MAX_SAFE_INTEGER` sin
  cambiar su representación; el protocolo Python actual usa números JSON.
- CRC32 detecta corrupción accidental, pero no autentica frames ni endpoints.
