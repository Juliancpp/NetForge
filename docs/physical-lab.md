# NetForge F10 — Guía preliminar de laboratorio físico

Esta guía prepara el entorno; no registra ni afirma resultados WLAN. Sustituye todos
los marcadores por valores obtenidos en el laboratorio.

## Distribución

| Equipo | Componentes | APIs expuestas |
|---|---|---|
| Computador 1 | Server y Server Dashboard | TCP 8000 sólo en la WLAN del laboratorio |
| Computador 2 | Agent A y Agent Dashboard | Agent REST/eventos sólo en `127.0.0.1` |
| Computador 3 | Agent B y Agent Dashboard | Agent REST/eventos sólo en `127.0.0.1` |

Los tres equipos deben estar en la misma WLAN. La topología NFP continúa siendo un
switch lógico sobre WebSockets; no representa asociaciones físicas del access point.

## Requisitos mínimos

- Tres computadores capaces de ejecutar la versión de Python y Node declarada por el
  proyecto; Computador 1 además aloja el Server.
- Un access point WLAN administrable o cuya política de aislamiento pueda verificarse.
- Chrome/Chromium en los equipos que abren dashboards.
- Repositorio y dependencias instalados localmente en cada computador, sin depender de
  servicios cloud durante el experimento.
- Acceso autorizado a la configuración limitada del firewall y, cuando corresponda,
  a la configuración del access point.

## 1. Inventario y direcciones

En cada equipo registra SO, versión de Python/Node, interfaz WLAN, SSID y dirección IP.

```sh
ip -brief address
ip route
```

Define en los terminales, sin copiar direcciones de ejemplo como si fueran reales:

```sh
export SERVER_WLAN_IP='<IP real del computador 1>'
export AGENT_A_WLAN_IP='<IP real del computador 2>'
export AGENT_B_WLAN_IP='<IP real del computador 3>'
```

Comprueba que las direcciones pertenecen a la red esperada y que no son interfaces de
VPN, contenedor o loopback.

## 2. Diagnóstico de conectividad y aislamiento del AP

Desde ambos Agents:

```sh
ping -c 3 "$SERVER_WLAN_IP"
```

Tras iniciar el Server:

```sh
curl -fsS "http://$SERVER_WLAN_IP:8000/health"
```

Si ambos fallan pese a rutas y firewall correctos, revisa en el access point opciones
como **AP isolation**, **client isolation**, red de invitados o bloqueo peer-to-peer.
No desactives esas opciones sin autorización del responsable del laboratorio.

## 3. Firewall limitado

El Server necesita TCP 8000 desde las dos IP de Agent y desde el navegador que abra el
Server Dashboard. No abras todos los servicios ni desactives globalmente el firewall.
Ejemplo firewalld temporal, ejecutado en Computador 1:

```sh
sudo firewall-cmd --add-rich-rule="rule family=ipv4 source address=$AGENT_A_WLAN_IP port port=8000 protocol=tcp accept"
sudo firewall-cmd --add-rich-rule="rule family=ipv4 source address=$AGENT_B_WLAN_IP port port=8000 protocol=tcp accept"
```

Registra y elimina al cerrar exactamente las reglas añadidas:

```sh
sudo firewall-cmd --remove-rich-rule="rule family=ipv4 source address=$AGENT_A_WLAN_IP port port=8000 protocol=tcp accept"
sudo firewall-cmd --remove-rich-rule="rule family=ipv4 source address=$AGENT_B_WLAN_IP port port=8000 protocol=tcp accept"
```

Adapta la sintaxis al firewall real. No uses reglas permanentes sin aprobación.

## 4. Server — Computador 1

El token se mantiene fuera del bundle. El Dashboard se abre localmente, por lo que el
origen CORS puede seguir siendo loopback. Si se sirve desde otra dirección, añade su
origen exacto; nunca uses `*`.

```sh
export NETFORGE_ADMIN_TOKEN='<token temporal del laboratorio>'
PYTHONPATH=backend .venv/bin/python scripts/server_api.py \
  --host 0.0.0.0 --port 8000 \
  --db "$HOME/.local/share/netforge/f10/server.sqlite3" \
  --cors-origin http://127.0.0.1:5173
```

Dashboard local:

```sh
cd frontend
VITE_NETFORGE_SERVER_REST_URL="http://$SERVER_WLAN_IP:8000" \
VITE_NETFORGE_SERVER_NFP_URL="ws://$SERVER_WLAN_IP:8000/ws" \
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8001 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8001/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5173
```

No expongas Vite a la WLAN si el Dashboard sólo se utiliza en Computador 1.
Introduce el token temporal mediante **Server → Settings**; no lo copies a una
variable `VITE_*`, `localStorage` ni `sessionStorage`.

## 5. Agent A — Computador 2

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py \
  --node-id f10-agent-a --virtual-mac 02:00:00:00:10:01 \
  --server-url "ws://$SERVER_WLAN_IP:8000/ws" \
  --data-dir "$HOME/.local/share/netforge/f10/agent-a" \
  --persistence-db "$HOME/.local/share/netforge/f10/agent-a.sqlite3" \
  --host 127.0.0.1 --port 8001 \
  --cors-origin http://127.0.0.1:5173
```

```sh
curl -fsS -X POST -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:8001/api/v1/connect
```

```sh
cd frontend
VITE_NETFORGE_SERVER_REST_URL="http://$SERVER_WLAN_IP:8000" \
VITE_NETFORGE_SERVER_NFP_URL="ws://$SERVER_WLAN_IP:8000/ws" \
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8001 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8001/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5173
```

## 6. Agent B — Computador 3

Repite el procedimiento con identidad, MAC y almacenamiento distintos:

```sh
PYTHONPATH=backend .venv/bin/python scripts/agent_api.py \
  --node-id f10-agent-b --virtual-mac 02:00:00:00:10:02 \
  --server-url "ws://$SERVER_WLAN_IP:8000/ws" \
  --data-dir "$HOME/.local/share/netforge/f10/agent-b" \
  --persistence-db "$HOME/.local/share/netforge/f10/agent-b.sqlite3" \
  --host 127.0.0.1 --port 8001 \
  --cors-origin http://127.0.0.1:5173
```

Conecta y levanta su frontend local con las mismas variables de Agent A. Nunca reutilices
el directorio, SQLite, Node ID o MAC del otro Agent.

## 7. Checklist antes de medir

- Server muestra dos sesiones online y dos MAC virtuales distintas.
- Ambos reportes TELEMETRY están `AVAILABLE`.
- VLAN inicial coincide con el plan experimental.
- Relojes de los tres equipos están sincronizados y se registra su desfase.
- No hay VPN, proxy o ahorro de energía alterando la WLAN sin documentarlo.
- Agent REST y su WebSocket local siguen ligados a `127.0.0.1`.
- Sólo TCP 8000 del Server está accesible desde los equipos autorizados.
- Se registra modelo del AP, banda, canal, ancho, RSSI disponible y distancia.

## 8. Cierre

1. Detén Vite y Agents con `Ctrl-C` para permitir flush SQLite.
2. Detén el Server con `Ctrl-C`.
3. Comprueba que no quedan procesos NetForge.
4. Retira las reglas temporales del firewall.
5. Conserva bases y evidencia con identificadores de experimento; no las copies al
   repositorio si contienen datos del laboratorio.
6. Registra fallos, reinicios, topología física y condiciones de radio junto a las
   mediciones. No mezcles resultados loopback con resultados WLAN.

## Limitaciones de confianza

La correlación TELEMETRY vincula reportes a la sesión WebSocket, pero no es autenticación
criptográfica. El token administrativo protege mutaciones HTTP, no convierte la WLAN
en una red confiable. F10 debe ejecutarse en una red controlada y sin exponer NetForge
a Internet.
