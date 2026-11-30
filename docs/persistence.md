# Persistencia SQLite (F09-D2)

NetForge mantiene una base independiente para el Server y otra para cada Agent. El
estado operativo continúa en memoria: SQLite conserva historia experimental, pero no
restaura sockets, MAC learning, ACK pendientes ni transferencias reanudables.

## Ubicación y configuración

El entrypoint normal del Server usa
`~/.local/share/netforge/server/history.sqlite3`; `NETFORGE_SERVER_DB` permite elegir
otra ruta. `ServerConfig.persistence_path=None` desactiva explícitamente la historia,
algo útil en pruebas aisladas. Cada Agent usa `<data_dir>/history.sqlite3`, salvo que
`AgentConfig.persistence_path` indique otra ubicación. Las rutas predeterminadas están
fuera del repositorio Git.

SQLite se inicializa idempotentemente con WAL, foreign keys, busy timeout de 5000 ms
y `PRAGMA user_version=1`. No se añadió ORM ni dependencia externa. Las escrituras son
consultas parametrizadas dentro de transacciones `BEGIN IMMEDIATE`.

## Esquema v1

Server:

- `sessions`: UUID, Node ID, MAC, última VLAN, conexión, cierre y motivo.
- `network_events`: ID proceso/secuencia, timestamp UTC, tipo, correlación y metadata
  segura en JSON.
- `telemetry_samples`: clave `(reporting_session, report_sequence)`, instancia,
  timestamps y métricas validadas.
- `transmission_reports`: clave `(reporting_session, transmission_id)` y UPSERT.
- `transfer_reports`: clave `(reporting_session, transfer_id, direction)`; las
  observaciones entrante y saliente permanecen separadas.

Agent:

- `transmissions`: resultados terminales sin payload de aplicación.
- `transfers`: metadatos, estado, métricas, SHA-256 y referencia relativa al archivo.

Los archivos binarios permanecen en `received/`; SQLite nunca contiene sus bytes ni
tokens administrativos. El Server nunca almacena archivos.

## Escritura asíncrona

Cada proceso tiene un worker y una cola acotada. El valor predeterminado es 2048
elementos para Server y 1024 para Agent, lotes de hasta 64 y flush de shutdown de 5 s.
El camino de trama, ACK, heartbeat y TELEMETRY sólo intenta encolar y no espera a
SQLite.

Si la cola está llena, una muestra o evento prescindible se descarta. Una sesión o
resultado terminal intenta desplazar el elemento no crítico más antiguo; si toda la
cola contiene elementos críticos, también se rechaza. Los contadores `queue_depth`,
`records_written`, `records_dropped`, `write_errors` y `last_successful_write` hacen
visible el resultado. Una admisión no equivale a persistencia hasta una escritura
exitosa.

Un error de inicialización o escritura deja el plano de datos funcionando en modo
degradado, con `available=false`. Los endpoints históricos responden 503. No se ejecuta
`VACUUM` en el camino crítico.

## Recuperación

Al iniciar el Server, las sesiones sin cierre se marcan interrumpidas por reinicio.
El Node Registry, conexiones y MAC table empiezan vacíos; la telemetría antigua no se
atribuye a sesiones nuevas.

Al iniciar un Agent, sus transferencias no terminales pasan a `FAILED` con motivo de
interrupción. La limpieza existente elimina uploads temporales y archivos `.part`.
No se restauran transmisiones pendientes, no se reenvían mensajes y no se reanudan
archivos.

Las transferencias entrantes completadas se reconstruyen en el historial en memoria.
Antes de cada descarga se valida ruta relativa autorizada, ausencia de symlink, tamaño
y SHA-256. Si el archivo desapareció o cambió, la API devuelve 404 y deshabilita su
descarga sin presentar el sustituto como original.

## API histórica

Server:

- `GET /api/v1/history/sessions`
- `GET /api/v1/history/events`
- `GET /api/v1/history/telemetry`
- `GET /api/v1/history/transmissions`
- `GET /api/v1/history/transfers`

Agent:

- `GET /api/v1/history/transmissions`
- `GET /api/v1/history/transfers`

Todas aceptan `limit` (1–200, predeterminado 100), `offset`, rango `start`/`end` y los
filtros pertinentes de sesión, nodo, VLAN, UUID, estado, dirección, evento o tipo de
trama. El orden es timestamp descendente y `rowid` descendente. El snapshot operativo
no carga historia SQLite.

```sh
curl -fsS 'http://127.0.0.1:8000/api/v1/history/sessions?limit=20&node_id=node-a'
curl -fsS 'http://127.0.0.1:8000/api/v1/history/telemetry?limit=50&offset=0'
curl -fsS 'http://127.0.0.1:8001/api/v1/history/transfers?status=COMPLETED'
sqlite3 ~/.local/share/netforge/server/history.sqlite3 'PRAGMA user_version;'
sqlite3 ~/.local/share/netforge/server/history.sqlite3 '.tables'
sqlite3 ~/.local/share/netforge/server/history.sqlite3 \
  'SELECT node_id,connected_at,disconnected_at FROM sessions ORDER BY connected_at DESC LIMIT 10;'
```

La observabilidad está en `GET /api/v1/metrics` de Server y Agent, bajo
`persistence`. No se exponen rutas privadas.

## Retención

La ventana predeterminada es 30 días. Los máximos Server son 100000 eventos, 50000
muestras, 10000 sesiones, 10000 transmisiones y 10000 transferencias. El Agent conserva
10000 transmisiones y 10000 transferencias. La poda ocurre dentro de lotes, nunca
elimina transferencias activas y no borra archivos publicados aunque el registro sea
expulsado. La cuota de archivos recibidos continúa regida por `max_received_bytes`.

## Integración visual F09-D3

Server → Historical Data consulta una página a la vez, reinicia `offset` al cambiar
filtros y no inventa un total que la API no proporciona. Server y Agent Metrics
muestran `enabled`, `available`, profundidad/capacidad, escritos, descartados,
errores y último write sin exponer rutas. Cualquier descarte o error produce estado
Degraded; deshabilitado e inaccesible se distinguen de Healthy.

Agent Messages y File Transfer separan el historial operativo del persistente. Los
registros recuperados no se presentan como pendientes. La descarga posterior a un
reinicio usa el mismo UUID y el endpoint existente, que revalida ubicación, symlink,
tamaño y SHA-256; tras un 404 confirmado la UI elimina la elegibilidad local hasta la
siguiente consulta.
