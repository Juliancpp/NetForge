# Browser Agent: protocolo NFP TypeScript (F09-W1)

## Alcance

NetForge conserva los Native Agents Python y añade una biblioteca de protocolo para
futuros Browser Agents. La implementación TypeScript vive en
`frontend/src/lib/nfp/` y usa únicamente `Uint8Array`, `ArrayBuffer`, `DataView`,
`TextEncoder`, `TextDecoder` y Web Crypto. No usa `Buffer` ni APIs de Node durante la
ejecución en navegador.

La validación de bytes no usa `instanceof Uint8Array`, porque Vitest/jsdom y los
navegadores pueden entregar typed arrays creados por otro realm. Se exige una vista
real reconocida por `ArrayBuffer.isView` cuya marca interna sea exactamente
`Uint8Array`. Esto admite subarrays sin copiar ni perder `byteOffset` o `byteLength`,
pero rechaza `DataView`, `Uint8ClampedArray`, otros typed arrays, arrays ordinarios y
objetos que sólo imitan `Symbol.toStringTag`.

F09-W1 implementa codecs y validación. No implementa Join, Browser Engine, sockets,
Stop-and-Wait, timers, descubrimiento, almacenamiento ni interfaz. Esas piezas no
deben inferirse de la existencia de la biblioteca.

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
debe diseñarse en F09-W2 o posterior; W1 sólo genera valores en memoria.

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

La prueba cruzada se omite intencionalmente si
`NETFORGE_NFP_PYTHON_VECTORS` no está definido; así la suite ordinaria no confunde
un fixture ausente con un resultado de interoperabilidad. Para validar W1 se debe
ejecutar la secuencia completa anterior.

## Limitaciones pendientes

- No hay conexión WebSocket directa ni negociación HELLO/HELLO_ACK desde navegador.
- No hay Browser Engine, heartbeat, ARQ, deduplicación ni cola de escritura.
- No hay UI Join ni selector de peers.
- No hay hashing SHA-256, transferencia completa ni almacenamiento de archivos.
- No hay reporter de telemetría del Browser Agent.
- El JSON no puede expresar contadores por encima de `Number.MAX_SAFE_INTEGER` sin
  cambiar su representación; el protocolo Python actual usa números JSON.
- CRC32 detecta corrupción accidental, pero no autentica frames ni endpoints.
