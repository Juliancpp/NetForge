# NetForge F09-E — Release Candidate

Estado: **IMPLEMENTADO, PENDIENTE DE VALIDACIÓN MANUAL**.

Este bloque no añade funciones al protocolo ni a los planos de datos. Consolida la
configuración reproducible, una aceptación integral y el procedimiento de entrega a
F10. Las cifras obtenidas por el ejecutor F09-E son loopback lógico y no deben
presentarse como mediciones WLAN.

## Superficie auditada

La inspección cubre NFP v1.0, Server/Agent lifecycle, Stop-and-Wait, switching, VLAN,
fault injection, transferencia, TELEMETRY v1, SQLite, REST/WebSocket, CORS, API client,
dashboards y scripts F09-A–D3. Los componentes funcionales existentes se reutilizan.

Defectos de integración corregidos para el RC:

1. El proyecto no tenía un launcher Server equivalente al launcher Agent para declarar
   host, puerto, SQLite y orígenes CORS exactos. `scripts/server_api.py` cubre esa
   configuración y mantiene el token exclusivamente en `NETFORGE_ADMIN_TOKEN`.
2. `scripts/agent_api.py` no permitía declarar CORS ni una base SQLite explícita. Las
   opciones `--cors-origin` y `--persistence-db` permiten instancias independientes sin
   cambiar sus valores seguros predeterminados.
3. La evidencia de las fases anteriores tenía ubicaciones específicas. El ejecutor RC
   admite `--evidence-dir`, genera JSON/Markdown/capturas/logs y usa por defecto un
   directorio ignorado por Git.
4. No existía una secuencia única que combinara UI, dos Agents, telemetría, archivos y
   reinicios. `scripts/run_f09e_acceptance.py` prepara el laboratorio y
   `scripts/test_f09e_release_candidate.py` ejecuta siete escenarios reutilizando los
   helpers headless existentes.

## Inicio loopback manual

Usa directorios distintos y no introduzcas el token en una variable `VITE_*`.

Terminal 1 — Server:

```sh
NETFORGE_ADMIN_TOKEN='replace-with-a-lab-token' PYTHONPATH=backend \
  .venv/bin/python scripts/server_api.py \
  --host 127.0.0.1 --port 8000 \
  --db /tmp/netforge-rc/server.sqlite3 \
  --cors-origin http://127.0.0.1:5173 \
  --cors-origin http://127.0.0.1:5174
```

Terminal 2 — Agent A:

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py \
  --node-id rc-agent-a --virtual-mac 02:00:00:00:00:01 \
  --server-url ws://127.0.0.1:8000/ws \
  --data-dir /tmp/netforge-rc/agent-a \
  --persistence-db /tmp/netforge-rc/agent-a.sqlite3 \
  --host 127.0.0.1 --port 8001 \
  --cors-origin http://127.0.0.1:5173
```

Terminal 3 — Agent B:

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py \
  --node-id rc-agent-b --virtual-mac 02:00:00:00:00:02 \
  --server-url ws://127.0.0.1:8000/ws \
  --data-dir /tmp/netforge-rc/agent-b \
  --persistence-db /tmp/netforge-rc/agent-b.sqlite3 \
  --host 127.0.0.1 --port 8002 \
  --cors-origin http://127.0.0.1:5174
```

Conecta ambos:

```sh
curl -fsS -X POST -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:8001/api/v1/connect
curl -fsS -X POST -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:8002/api/v1/connect
```

Terminal 4 — Server Dashboard y Agent A:

```sh
cd frontend
VITE_NETFORGE_SERVER_REST_URL=http://127.0.0.1:8000 \
VITE_NETFORGE_SERVER_NFP_URL=ws://127.0.0.1:8000/ws \
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8001 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8001/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5173
```

Terminal 5 — Agent B Dashboard:

```sh
cd frontend
VITE_NETFORGE_SERVER_REST_URL=http://127.0.0.1:8000 \
VITE_NETFORGE_SERVER_NFP_URL=ws://127.0.0.1:8000/ws \
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8002 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8002/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5174
```

## Aceptación integral preparada

El ejecutor requiere que 8000–8002, 5173–5174 y 9222 estén libres, además de Chromium
o Google Chrome. Crea almacenamiento temporal aislado y lo elimina al terminar salvo
que se indique `--keep-lab-data`. `--suite` selecciona la regresión y conserva `f09e`
como valor predeterminado.

```sh
PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09e \
  --evidence-dir "$PWD/.netforge-evidence/f09e-manual-001"
```

Para conservar las bases tras la prueba:

```sh
PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09e \
  --evidence-dir "$PWD/.netforge-evidence/f09e-manual-002" \
  --lab-dir /tmp/netforge-f09e-manual-002 --keep-lab-data
```

Los siete escenarios son:

| # | Escenario | Evidencia mínima |
|---:|---|---|
| 1 | Inicio y conexión | sesiones distintas, VLAN 10, topology y telemetría |
| 2 | Switching | clear, aprendizaje, flooding, forwarding y Traffic Monitor |
| 3 | VLAN | fallo inter-VLAN y recuperación en VLAN compatible |
| 4 | ARQ/CRC | ACK drop, entrega única, retransmisión, CRC remoto y telemetría |
| 5 | Archivo/rendimiento | progreso, bytes/SHA-256, baseline y 100 ms por dirección |
| 6 | Persistencia | reinicio Server/Agent, historia y descarga por UUID |
| 7 | Recuperación/cierre | backend inaccesible, UI recuperada y limpieza final |

## Evidencia

El directorio elegido contiene:

- `results.json`: matriz y medidas estructuradas.
- `report.md`: matriz humana PASS/FAIL.
- `01-*.png` a `07-*.png`: capturas del navegador real.
- `downloads/`: archivos descargados usados para verificar SHA-256.
- logs separados de Server, Agents, Vite y Chrome.
- `lifecycle.json`: procesos detenidos, puertos liberados, `.part` y uploads
  abandonados.

`results.json` conserva RTT, duración, goodput, retransmisiones, errores CRC, SHA-256,
aprendizaje/flooding/forwarding, aislamiento VLAN y recuperación SQLite observados. No
se prellenan resultados y cada ejecución debe usar un directorio de evidencia nuevo.

Un fallo produce salida distinta de cero y queda registrado. El script no sustituye
datos reales por fixtures ni completa intervalos con mediciones inventadas.

### Regresión headless F09-A–F09-D3

Cada comando crea Server, dos Agents, dos Vite, un perfil Chrome, SQLite y directorios
de datos nuevos. Los directorios de evidencia indicados deben no existir antes de la
ejecución:

```sh
PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09a --evidence-dir "$PWD/.netforge-evidence/final/f09a"

PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09b --evidence-dir "$PWD/.netforge-evidence/final/f09b"

PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09c --evidence-dir "$PWD/.netforge-evidence/final/f09c"

PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09d3 --evidence-dir "$PWD/.netforge-evidence/final/f09d3"
```

Para repetir también la aceptación RC con la misma infraestructura:

```sh
PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09e --evidence-dir "$PWD/.netforge-evidence/final/f09e"
```

F09-A exige y verifica contadores de aplicación inicialmente en cero. Todas las suites
esperan dos sesiones online antes de abrir Chrome. F09-D3 registra los procesos que
crea durante reinicios y utiliza el mismo root para Server SQLite, Agent SQLite y
archivos recibidos. `suite-result.json` conserva el script y su código de salida;
`lifecycle.json` conserva la limpieza y liberación de puertos. Capturas, downloads,
inputs y logs quedan dentro del directorio de evidencia de esa ejecución, nunca en
`docs/evidence` cuando se usa el launcher.

## Comandos de validación manual

Focalizada RC:

```sh
PYTHONPATH=scripts .venv/bin/python scripts/run_f09e_acceptance.py \
  --suite f09e \
  --evidence-dir "$PWD/.netforge-evidence/f09e-rc"
```

Regresión backend (dos ejecuciones consecutivas de la suite):

```sh
cd backend
../.venv/bin/python -m pytest -v -p no:cacheprovider
../.venv/bin/python -m pytest -v -p no:cacheprovider
../.venv/bin/python -m ruff check . --no-cache
../.venv/bin/python -m ruff format --check . --no-cache
../.venv/bin/python -m pip check
```

Regresión frontend:

```sh
cd frontend
npm run build
npx tsc --noEmit
npm test
```

Auditoría frontend global, reportando por separado la deuda histórica de formato:

```sh
cd frontend
npm run lint
npx prettier --check .
```

F09-E no modifica fuentes frontend, por lo que no existe un subconjunto nuevo de
TS/TSX que pueda ocultar la deuda histórica mediante una selección artificial.

Integridad del árbol:

```sh
cd ..
git diff --check
```

Las 18 pruebas headless anteriores se ejecutan mediante las suites `f09a`, `f09b`,
`f09c` y `f09d3` anteriores. Cada suite debe ejecutarse de forma independiente para no
compartir contadores, SQLite, archivos o perfil de navegador.

## Criterios de aceptación

F09-E sólo puede confirmarse cuando el operador aporte:

- siete escenarios RC en PASS;
- regresión backend y frontend sin regresiones;
- SHA-256 original igual al descargado antes y después del reinicio;
- goodput con latencia inferior al baseline e integridad preservada;
- `lifecycle.json` sin parciales ni uploads abandonados;
- `git diff --check` correcto.

Hasta recibir esos resultados, el estado permanece **pendiente de validación manual**.

## Limitaciones conocidas

- La telemetría es declarativa y no constituye prueba criptográfica.
- Stop-and-Wait reduce goodput al aumentar RTT; no existe Sliding Window.
- No hay reanudación de archivos, restauración de ARQ ni sesiones WebSocket.
- El historial no expone un total global; el dashboard pagina sin inventarlo.
- SQLite conserva metadatos, no contenido binario.
- La deuda histórica de formato frontend permanece fuera del RC.
- F10 debe medir WLAN física; ningún valor loopback del RC es resultado físico.
