# Agent Dashboard F09-C

La interfaz Agent usa exclusivamente el backend local configurado. No crea mensajes, archivos, frames ni métricas en el navegador: el Agent Engine continúa siendo la fuente de verdad.

## Vistas y contratos

| Vista | Operaciones reales |
| --- | --- |
| Connection | `GET /api/v1/status`, `POST /api/v1/connect`, `POST /api/v1/disconnect` y `GET /api/v1/nodes` |
| Messages | `POST /api/v1/messages`, historial acotado del snapshot y `GET /api/v1/transmissions/{id}` |
| File Transfer | multipart `POST /api/v1/transfers`, historial/estado y `GET /api/v1/transfers/{id}/download` |
| Frame Inspector | `GET /api/v1/frames`, snapshot y eventos locales |
| Agent Metrics | `GET /api/v1/metrics`, snapshot, salud SQLite y métricas terminales por transferencia |
| Persistent history | `GET /api/v1/history/transmissions` y `/api/v1/history/transfers`, paginados |

Connection diferencia Agent REST, sesión NFP y WebSocket local de eventos. Sólo la URL NFP es editable; Node ID, MAC, sesión y VLAN se presentan como estado observado. La VLAN sigue bajo administración del Server.

Los selectores de destino excluyen al Agent local y deshabilitan peers offline o en otra VLAN. El backend conserva la validación definitiva. Messages calcula bytes UTF-8 con `TextEncoder`, limita DATA a 1500 bytes y muestra el estado confirmado por el registro ARQ. Una respuesta del formulario nunca se representa por sí sola como entrega.

El upload usa `file` y `destination_mac`. Terminar la subida HTTP sólo significa que el Agent aceptó el staging; la tabla sigue los bytes/chunks confirmados por NFP. Download sólo se habilita para entradas `COMPLETED` con `download_available=true`. Estados, fallo, duración, retransmisiones, goodput y tasa NFP permanecen nulos hasta que exista una medición real.

Frame Inspector conserva un buffer acotado de frames codificados reales y separa Magic, Version, Type, MACs, VLAN, Sequence, Length, Payload y CRC32 según NFP v1.0. Los frames corruptos se rechazan antes de decodificarse; el evento `CRC_ERROR` lo indica sin fabricar bytes inexistentes. ACKs enviados y recibidos se registran con su correlación de tipo.

## Dos interfaces Agent

Ejecuta Server y Agents como se describe en [Integración frontend](frontend-integration.md). Para abrir ambos Agents simultáneamente:

```sh
cd frontend
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8001 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8001/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5173
```

```sh
cd frontend
VITE_NETFORGE_AGENT_REST_URL=http://127.0.0.1:8002 \
VITE_NETFORGE_AGENT_EVENTS_URL=ws://127.0.0.1:8002/ws/v1/events \
npm run dev -- --host 127.0.0.1 --port 5174
```

Abre `/agent/connection`, conecta ambos a `ws://127.0.0.1:8000/ws` y usa Messages o File Transfers. Los orígenes 5173/5174 están autorizados por la configuración local predeterminada; otros hosts deben declararse explícitamente.

## Errores y límites

- Un mensaje durante una transferencia saliente activa recibe HTTP 409 y el error permanece visible.
- Un backend inaccesible muestra `Agent API error`; nunca activa fixtures automáticamente.
- El estado reciente de frames, mensajes y eventos es acotado y vive en memoria; los
  resultados terminales de transmisiones y transferencias se muestran además desde
  SQLite como historial de sesiones anteriores.
- Los archivos publicados permanecen en el almacenamiento controlado del Agent y no se sobrescriben silenciosamente.
- No existe reanudación entre sesiones. Una descarga histórica sólo se habilita para
  una entrada recibida `COMPLETED` y elegible; un 404 por archivo ausente o modificado
  deshabilita el control sin fabricar contenido.
- Las mediciones y evidencias F09-C son loopback lógico, no rendimiento WLAN físico.

La matriz headless reproducible está en `scripts/test_f09c_agent_dashboard.py` y genera cinco capturas `docs/evidence/f09-c-*.png`.
