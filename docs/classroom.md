# NetForge Classroom Edition

## Alcance

Classroom Edition permite que un único computador ejecute el Server y el frontend.
Los participantes abren `/join` desde la misma WLAN y ejecutan un Browser Agent NFP
dentro de Chrome, Firefox o Safari. No necesitan Python, Node.js ni un backend local.
El Browser Agent usa directamente WebSocket; los mensajes no pasan por un endpoint
REST que simule al Agent.

La WLAN, el Access Point, TCP/IP y WebSocket son la conectividad física/de transporte.
El switch, las MAC virtuales, VLAN, CRC32 y Stop-and-Wait son el laboratorio lógico
NFP. Un navegador no puede medir SSID, RSSI, canal, banda ni MAC física.

## Instalación en el computador Server

```bash
python -m pip install -e './backend[dev]'
cd frontend
npm install
cd ..
```

`qrcode` y `@types/qrcode` están declarados en `frontend/package.json` para generar el
QR localmente sin Internet (sin CDN ni servicio cloud). Es obligatorio ejecutar
`npm install` en `frontend/` antes de compilar, validar TypeScript o arrancar Vite.

## Arranque

Primero determine la dirección WLAN del computador Server, por ejemplo con
`ip -brief address`. No copie una dirección de esta documentación sin verificarla.

```bash
PYTHONPATH=backend .venv/bin/python scripts/run_classroom.py \
  --lan-address 192.168.100.16 \
  --name 'Laboratorio CMP 4005' \
  --admission-code 'NF-LAB-2026' \
  --ap-name 'AP Laboratorio 3'
```

El launcher muestra:

- participantes: `http://<LAN-IP>:5173/join`;
- administración: `http://<LAN-IP>:5173/server/classroom`;
- orígenes exactos permitidos (el origen LAN y, cuando `--bind-address` incluye
  loopback o `0.0.0.0`, también `http://127.0.0.1:<port>` y `http://localhost:<port>`);
- código de ingreso;
- archivo privado del token administrativo.

La IP no está incorporada al bundle. El launcher configura REST, WebSocket, CORS,
Origin y Join URL para la ejecución actual. SQLite queda por defecto en
`~/.local/share/netforge/classroom/server.sqlite3`; un arranque posterior no elimina
el historial.

## Admisión

`POST /api/v1/classroom/admissions` valida el código en Server y emite un ticket
aleatorio, corto, de **un solo uso** y ligado a `node_id` y `virtual_mac` (TTL por
defecto `60 s`). `HELLO` lleva metadata opcional `client_type` y `admission_ticket`;
el header NFP v1 no cambia.

En modo Classroom seguro:

- `HELLO` sin ticket, con ticket consumido, expirado o ligado a otra identidad es
  rechazado con `ADMISSION_REJECTED`.
- `ClassroomAdmission.consume` elimina el ticket al validarlo (`pop`), por lo que no
  puede reutilizarse tras una desconexión o en otro handshake.
- Durante una reconexión en `/join`, `BrowserAgentEngine` descarta cualquier ticket ya
  enviado o expirado y solicita automáticamente una admisión nueva mediante
  `POST /api/v1/classroom/admissions` (deteniéndose si recibe HTTP `403` o un segundo
  `ADMISSION_REJECTED` consecutivo, sin reutilizar indefinidamente tickets vencidos).
- Un Native Agent que entre a un Classroom seguro debe recibir su propio ticket
  mediante `AgentConfig.admission_ticket` (o `--admission-ticket-file` en
  `scripts/agent_api.py`). El ticket se consume en el primer `HELLO` y no se reutiliza
  en reconexiones posteriores. El modo Server histórico conserva compatibilidad Native
  cuando `classroom_enabled` está deshabilitado.

También se aplican límite de sesiones concurrentes, límite de tickets pendientes, rate
limit de admisión por IP, timeout de `HELLO`, tamaño máximo WebSocket (`256 KiB`) y
allowlist exacta de `Origin` (nunca `*`). `Origin` es una defensa adicional, no
autenticación: clientes no-browser pueden omitirlo o falsificarlo y por eso también
necesitan ticket.

El token administrativo nunca usa una variable `VITE_*`, nunca se entrega a `/join`
y se conserva en un archivo con modo `0600`. El código de ingreso no otorga permisos
administrativos.

## Uso

1. El estudiante abre la Join URL o escanea el QR local en `/server/classroom`.
2. Introduce alias y código.
3. Server asigna sesión y VLAN.
4. Selecciona un peer compatible y envía DATA.
5. La UI muestra `WAITING_ACK`, `RETRANSMITTING`, `DELIVERED` o `FAILED`, además de
   RTT, retransmisiones, CRC y duplicados.
6. El docente puede inspeccionar clientes (`browser`/`native`/`unknown`), cambiar VLAN
   o armar fallos desde el dashboard Server.

Los archivos desde Browser Agents están deshabilitados. Los Native Agents conservan la
transferencia de archivos existente.

## Fedora y firewall

Abra únicamente los puertos del laboratorio para la zona/interfaz WLAN elegida y
retírelos al terminar:

```bash
sudo firewall-cmd --zone=home --add-port=5173/tcp
sudo firewall-cmd --zone=home --add-port=8000/tcp
# al cerrar
sudo firewall-cmd --zone=home --remove-port=5173/tcp
sudo firewall-cmd --zone=home --remove-port=8000/tcp
```

No desactive globalmente el firewall. Verifique que el AP no tenga client isolation,
que participantes alcancen ambos puertos y que el laboratorio no esté expuesto a
Internet.

## Validación manual

```bash
PYTHONPATH=backend .venv/bin/python -m pytest backend/tests/test_classroom.py -v -p no:cacheprovider
PYTHONPATH=backend .venv/bin/python -m ruff check backend scripts/run_classroom.py scripts/classroom_apps.py scripts/classroom_acceptance_apps.py scripts/run_classroom_acceptance.py scripts/test_classroom_browser.py scripts/agent_api.py --no-cache
cd frontend
npx tsc --noEmit
npm run build
npm test -- src/test/browser-agent.test.ts src/test/app-routing.test.tsx
cd ..
PYTHONPATH=backend .venv/bin/python scripts/run_classroom_acceptance.py
```

La aceptación real (`run_classroom_acceptance.py`) requiere Chromium o Google Chrome
(`NETFORGE_CHROME` opcional) y puertos libres `8000`, `8001`, `5173` y `9222`. Levanta
Server, Native Agent, frontend y Chrome en almacenamiento temporal y guarda logs,
capturas, `results.json`, `report.md` y `lifecycle.json` bajo
`.netforge-evidence/classroom/<timestamp>/`.

## Cierre y diagnóstico

Ctrl+C detiene los dos hijos del launcher. Si un cliente no entra, revise en orden:

```bash
curl http://<LAN-IP>:8000/health
curl http://<LAN-IP>:8000/api/v1/classroom
curl http://<LAN-IP>:8000/nodes
```

Compruebe dirección IP, `Origin` configurado, caducidad del ticket, límite de
sesiones, aislamiento de clientes del AP y firewall. HTTP/WS no cifra: use sólo una
WLAN controlada y datos de prueba. Para una red no confiable se requiere HTTPS/WSS.

## Limitaciones

- `qrcode` y `@types/qrcode` deben instalarse con `npm install` antes de compilar o
  ejecutar pruebas frontend.
- Sin transferencia completa de archivos, IndexedDB avanzado o identidad institucional.
- El alias y la identidad son efímeros por pestaña; un reingreso voluntario crea otra
  identidad.
- Un Native Agent con `--admission-ticket-file` consume su ticket de un solo uso en el
  primer registro y necesita un ticket nuevo para reconectarse en modo Classroom seguro.
- La clasificación Native/Browser sólo se muestra cuando `HELLO` aporta metadata; de lo
  contrario es `unknown`.
- No hay mediciones WLAN físicas ni resultados de concurrencia masiva en esta fase.
- No debe publicarse Classroom Edition directamente en Internet.
