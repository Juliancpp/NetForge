# NetForge Experiment Design Notes

## Purpose

F06 implements the switching core of EXP-01 through EXP-03 in local loopback
integration tests. These are logical WebSocket results, not three physical computers
or WLAN measurements. Fault injection and ARQ experiments remain future work.

## Baseline configuration

| Setting | Initial value |
|---|---:|
| ACK timeout | 1000 ms |
| Maximum retransmissions | 3 |
| Heartbeat interval | 5 s |
| Offline timeout | 15 s |
| MAC aging | 300 s |
| Maximum NFP payload | 1500 bytes |

Use a monotonic clock, captured configuration, session ID, VLAN, source/destination virtual MAC, sequence number and random seed in every experiment record. Do not label a fixture as measured network performance.

## Proposed experiments

| ID | Scenario | Setup | Expected observable |
|---|---|---|---|
| EXP-01 | Known unicast | Two online nodes in VLAN 10; send DATA after learning | MAC table entry and one logical forwarding destination |
| EXP-02 | Unknown destination | Remove destination MAC entry | Flood only to other online VLAN-10 nodes; never ingress port or VLAN 20 |
| EXP-03 | VLAN isolation | Source VLAN 10, destination VLAN 20 | `VLAN_DROP`; no cross-VLAN delivery |
| EXP-04 | CRC rejection | Corrupt serialized DATA after CRC | Receiver rejects CRC; sender retransmits after timeout |
| EXP-05 | Lost ACK | Drop next ACK | Receiver delivers once, duplicate DATA is re-ACKed, sender eventually delivers |
| EXP-06 | Lost frame | Drop next DATA | No receiver delivery; retry up to configured maximum |
| EXP-07 | Pause/restore link | Pause pair then restore | Explicit logical blocking; behavior is not reported as WLAN outage |
| EXP-08 | Liveness | Stop heartbeats | Offline after 15 s; MAC entries cleaned and forwarding stops |

## F06 reproducible three-Agent experiment

Start the Server with an explicit local administration token, then three Agents with
distinct data directories and virtual MACs. Send A→B (initial flood reaches B and C;
C filters), B→A (learn B and forward), then A→B again (known unicast). Reassign C to
VLAN 20 with `PUT /api/v1/nodes/node-c/vlan` and `X-NetForge-Admin-Token`; A→C must
produce `VLAN_DROP` and no C application delivery. The automated integration test
`tests/test_switching_integration.py` executes this sequence, MAC aging and safe B
reconnection.

```sh
cd ~/repos/NetForge/backend
NETFORGE_ADMIN_TOKEN=lab-admin ../.venv/bin/python -m uvicorn \
  netforge.server.main:app --host 127.0.0.1 --port 8000
```

In two additional terminals keep B and C online while A transmits:

```sh
cd ~/repos/NetForge
.venv/bin/python scripts/agent.py --node-id node-b \
  --server-url ws://127.0.0.1:8000/ws --data-dir /tmp/netforge-b \
  --virtual-mac 02:00:00:00:00:02 --hold-seconds 60
.venv/bin/python scripts/agent.py --node-id node-c \
  --server-url ws://127.0.0.1:8000/ws --data-dir /tmp/netforge-c \
  --virtual-mac 02:00:00:00:00:03 --hold-seconds 60
.venv/bin/python scripts/agent.py --node-id node-a \
  --server-url ws://127.0.0.1:8000/ws --data-dir /tmp/netforge-a \
  --virtual-mac 02:00:00:00:00:01 --destination 02:00:00:00:00:02 \
  --message "flood then learn"
curl -X PUT http://127.0.0.1:8000/api/v1/nodes/node-c/vlan \
  -H 'X-NetForge-Admin-Token: lab-admin' -H 'Content-Type: application/json' \
  --data '{"vlan_id":20}'
```

## Measurement rules

- RTT is the monotonic interval between an NFP send attempt and its validated ACK. It is an experimental protocol value, not physical WLAN latency.
- Throughput must disclose payload-vs-wire-byte basis and sampling interval.
- Retransmission count distinguishes timeout retry from duplicate reception.
- CRC-error count reports NFP validation failures only.
- A fault injector record includes action, target identity, application point, probability/delay parameters and deterministic seed where random behavior exists.

## Review checklist before execution

1. Confirm both agents have unique Node IDs and locally administered virtual MACs.
2. Confirm the server-assigned VLAN and session ID are recorded.
3. State whether the intended result is delivery, retry, failure or VLAN discard.
4. Verify faults are disabled after each run and baseline is restored.
5. Preserve event logs and frame metadata without treating frontend fixtures as measured data.

## Open questions

- Define file-transfer payload metadata, chunk ordering and end-to-end file integrity semantics.
- Decide whether paused links queue or discard eligible messages.
- Define seeded pseudo-random behavior and reproducibility format for loss/BER/jitter.
- Establish API DTOs and automated integration tests before comparing experiment results.

## Rendimiento de archivos F08

Desde `backend/` ejecutar `../.venv/bin/python -m pytest -vs -p no:cacheprovider tests/test_file_performance.py`. El laboratorio usa dos Agents y un Server Uvicorn en loopback, HTTP y WebSockets reales. El archivo contiene 40 repeticiones de los bytes 0–255 (10.240 bytes, siete chunks). El timeout de ACK es 500 ms, con dos retransmisiones permitidas. Cada escenario comprueba también los bytes descargados.

| Retardo lógico añadido | Duración (ms) | Goodput (B/s) | Tasa NFP (B/s) | Reintentos |
| --- | ---: | ---: | ---: | ---: |
| Ninguno | 22,95 | 446.238 | 469.116 | 0 |
| 50 ms A→B | 475,89 | 21.518 | 22.621 | 0 |
| 50 ms A→B y 50 ms B→A | 929,67 | 11.015 | 11.579 | 0 |

Mediciones de una ejecución focalizada, con nombres de archivo de igual longitud y 10.765 bytes NFP por escenario. Stop-and-Wait impone una espera de ACK por cada una de las nueve tramas originales. El retardo en el enlace de vuelta afecta al ACK y al tiempo que el emisor debe esperar antes de enviar la siguiente trama. El rendimiento varía con la planificación local. Las pruebas WLAN físicas quedan pendientes.

Con el primer FILE_CHUNK descartado, el emisor registró 9 tramas originales, 10 intentos y escrituras exitosas, 1 retransmisión, 12.293 bytes NFP y 10.240 útiles. La duración fue 524,06 ms, el goodput 19.540 B/s y la tasa NFP 23.457 B/s. En el ensayo de enlace pausado, el emisor agotó dos reintentos después de confirmar datos. El receptor limpió el parcial con timeout de 2 s y la transferencia siguiente se descargó íntegra. En VLAN distintas la API rechazó la subida con 422. Tras restaurar la VLAN, la transferencia se completó.
