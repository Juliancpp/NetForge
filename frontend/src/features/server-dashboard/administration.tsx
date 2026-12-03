import { useState } from "react";
import {
  Cable,
  KeyRound,
  Layers,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Empty,
  Notice,
  PageHeading,
  Section,
} from "@/components/shared/ui";
import {
  translateBackendError,
  translateFaultStatus,
  translateFaultType,
} from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import { serverAdmin, useAdminSession } from "@/services/server-admin";

function message(error: unknown) {
  return error instanceof Error
    ? translateBackendError(error.message)
    : "El Servidor rechazó la operación.";
}

function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await operation();
      return true;
    } catch (caught) {
      setError(message(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

export function VlanManager() {
  const data = useNetwork();
  const [nodeId, setNodeId] = useState(data.agents[0]?.id ?? "");
  const [vlanId, setVlanId] = useState(String(data.vlans[0]?.id ?? 10));
  const mutation = useMutation();
  async function assign() {
    const node = data.agents.find((item) => item.id === nodeId);
    if (!node) {
      mutation.setError("Selecciona un agente conectado.");
      return;
    }
    if (
      !window.confirm(
        `¿Mover ${nodeId} de VLAN ${node.vlan} a VLAN ${vlanId}? Las transmisiones pendientes podrían interrumpirse por aislamiento VLAN.`,
      )
    )
      return;
    await mutation.run(() => serverAdmin.assignVlan(nodeId, Number(vlanId)));
  }
  return (
    <>
      <PageHeading
        title="Gestor de VLAN lógicas"
        description="Membresía real en el switch lógico NFP y reasignación autenticada. No existe enrutamiento inter-VLAN."
      />
      {mutation.error && (
        <div className="notice" role="alert">
          {mutation.error}
        </div>
      )}
      <Section title="Reasignar nodo a VLAN" icon={<Layers />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Agente
              <select
                data-testid="vlan-node"
                value={nodeId}
                onChange={(event) => setNodeId(event.target.value)}
              >
                <option value="">Selecciona un agente</option>
                {data.agents.map((agent) => (
                  <option key={agent.id}>{agent.id}</option>
                ))}
              </select>
            </label>
            <label className="field-label">
              VLAN destino
              <select
                data-testid="vlan-target"
                value={vlanId}
                onChange={(event) => setVlanId(event.target.value)}
              >
                {data.vlans.map((vlan) => (
                  <option key={vlan.id} value={vlan.id}>
                    VLAN {vlan.id} — {vlan.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Button
            data-testid="assign-vlan"
            className="mt-4"
            disabled={mutation.busy || !nodeId}
            onClick={() => void assign()}
          >
            {mutation.busy ? "Aplicando…" : "Aplicar asignación VLAN"}
          </Button>
        </div>
      </Section>
      <div className="overview-grid">
        {data.vlans.map((vlan) => {
          const members = data.agents.filter((agent) => agent.vlan === vlan.id);
          return (
            <Section
              key={vlan.id}
              title={`VLAN ${vlan.id} · ${vlan.name}`}
              action={
                <Badge tone={vlan.id === 20 ? "violet" : "cyan"}>
                  {members.length} nodos
                </Badge>
              }
            >
              <div className="p-5" data-testid={`vlan-${vlan.id}`}>
                {members.map((agent) => (
                  <div className="event-row" key={agent.id}>
                    <span className="mono">{agent.id}</span>
                    <span className="mono ml-auto text-muted-foreground">
                      {agent.mac}
                    </span>
                  </div>
                ))}
                {!members.length && (
                  <Empty>Sin agentes asignados a esta VLAN.</Empty>
                )}
              </div>
            </Section>
          );
        })}
      </div>
    </>
  );
}

export function AdminSettings() {
  const session = useAdminSession();
  const authenticated = session.status === "authenticated";
  const verifying = session.status === "verifying";
  const [value, setValue] = useState("");
  return (
    <>
      <PageHeading
        title="Acceso administrativo"
        description="Inicia una sola sesión de docente para habilitar VLAN, fallos y acciones operativas en todo el panel."
      />
      <Notice>
        La clave se mantiene únicamente en memoria durante esta pestaña: no se
        incorpora a URLs, almacenamiento del navegador ni registros. El
        Servidor continúa validando cada operación protegida.
      </Notice>
      <Section title="Sesión del docente" icon={<KeyRound />}>
        <div className="form-section">
          <label className="field-label max-w-xl">
            Clave de acceso administrativo
            <input
              data-testid="admin-token"
              type="password"
              autoComplete="off"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="Clave entregada al iniciar el aula"
            />
          </label>
          <div className="mt-4 flex gap-3">
            <Button
              data-testid="set-admin-token"
              disabled={!value.trim() || verifying}
              onClick={() => {
                void serverAdmin.authenticate(value);
                setValue("");
              }}
            >
              {verifying ? "Verificando…" : "Iniciar sesión administrativa"}
            </Button>
            <Button
              data-testid="clear-admin-token"
              variant="outline"
              disabled={!authenticated && !verifying}
              onClick={() => {
                serverAdmin.logout();
                setValue("");
              }}
            >
              Cerrar sesión administrativa
            </Button>
          </div>
          <p
            className="mt-4 text-sm"
            data-testid="admin-token-state"
            data-authenticated={authenticated ? "true" : "false"}
          >
            <Badge tone={authenticated ? "success" : "warning"}>
              {session.status === "authenticated"
                ? "Sesión administrativa activa en esta pestaña"
                : session.status === "verifying"
                  ? "Verificando la clave con el Servidor…"
                  : session.status === "rejected"
                    ? "Credencial administrativa rechazada"
                    : session.status === "connection-error"
                      ? "No fue posible verificar la sesión"
                      : "Sesión administrativa no iniciada"}
            </Badge>
          </p>
          {session.error && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {session.error}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Una vez iniciada, todas las vistas administrativas reutilizan esta
            sesión sin volver a solicitar la clave.
          </p>
        </div>
      </Section>
    </>
  );
}

const labExperiments = [
  [
    "1. Comunicación normal",
    "Ambos nodos en la misma VLAN sin fallos activos: envío DATA → FORWARD/FLOOD → ACK válido.",
  ],
  [
    "2. Aprendizaje MAC",
    "Limpia la tabla MAC: la primera trama inunda (FLOOD); tras MAC_LEARNED, la siguiente reenvía directo (FORWARD).",
  ],
  [
    "3. Aislamiento VLAN",
    "Asigna nodos a VLAN distintas (10 vs 20): el switch lógico descarta tramas con VLAN_DROP.",
  ],
  [
    "4. Pérdida de ACK (drop_ack)",
    "Intercepta el siguiente ACK B→A: observarás TIMEOUT, RETRANSMISSION y DUPLICATE_DETECTED en B.",
  ],
  [
    "5. Corrupción CRC (corrupt_frame)",
    "Altera un bit de la próxima trama: el receptor detecta CRC_ERROR, descarta y el emisor retransmite.",
  ],
  [
    "6. Latencia añadida",
    "Retrasa la entrega en el planificador del Servidor (ms), elevando el RTT medido por ARQ.",
  ],
  [
    "7. Jitter (variación)",
    "Introduce variación aleatoria sobre la latencia base (ms), generando RTT variable entre tramas.",
  ],
  [
    "8. Pérdida de tramas",
    "Aplica pérdida probabilística (%) o drop_frame puntual para demostrar recuperación Stop-and-Wait ARQ.",
  ],
] as const;

export function FaultAndNetworkControls() {
  const data = useNetwork();
  const nodes = data.agents;
  const [source, setSource] = useState(nodes[0]?.id ?? "");
  const [destination, setDestination] = useState(
    nodes[1]?.id ?? nodes[0]?.id ?? "",
  );
  const [faultType, setFaultType] = useState<
    "drop_frame" | "drop_ack" | "corrupt_frame"
  >("drop_ack");
  const [frameType, setFrameType] = useState("DATA");
  const [latency, setLatency] = useState("0");
  const [jitter, setJitter] = useState("0");
  const [packetLoss, setPacketLoss] = useState("0");
  const [ber, setBer] = useState("0");
  const mutation = useMutation();
  const validFlow = source && destination && source !== destination;
  const flowFields = (
    <div className="form-grid">
      <label className="field-label">
        Agente origen
        <select
          data-testid="flow-source"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="">Selecciona origen</option>
          {nodes.map((node) => (
            <option key={node.id}>{node.id}</option>
          ))}
        </select>
      </label>
      <label className="field-label">
        Agente destino
        <select
          data-testid="flow-destination"
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
        >
          <option value="">Selecciona destino</option>
          {nodes.map((node) => (
            <option key={node.id}>{node.id}</option>
          ))}
        </select>
      </label>
    </div>
  );
  async function armFault() {
    await mutation.run(() =>
      serverAdmin.createFault({
        fault_type: faultType,
        source_node_id: source,
        destination_node_id: destination,
        frame_type: frameType,
      }),
    );
  }
  async function setCondition() {
    const values = {
      latency: Number(latency),
      jitter: Number(jitter),
      loss: Number(packetLoss),
      bitError: Number(ber),
    };
    if (
      values.latency < 0 ||
      values.latency > 5000 ||
      values.jitter < 0 ||
      values.jitter > 2000 ||
      values.loss < 0 ||
      values.loss > 100 ||
      values.bitError < 0 ||
      values.bitError > 1
    ) {
      mutation.setError(
        "Los valores de condición están fuera de los límites permitidos.",
      );
      return;
    }
    await mutation.run(() =>
      serverAdmin.putCondition({
        condition_id: `ui-${source}-${destination}`,
        source_node_id: source,
        destination_node_id: destination,
        latency_ms: values.latency,
        jitter_ms: values.jitter,
        packet_loss: values.loss,
        bit_error_rate: values.bitError,
      }),
    );
  }
  return (
    <>
      <PageHeading
        title="Simulación de fallos y condiciones de red"
        description="Controles autenticados sobre flujos lógicos dirigidos en NFP. Nunca alteran enlaces físicos ni se ejecutan automáticamente."
      />
      {mutation.error && (
        <div className="notice" role="alert">
          {mutation.error}
        </div>
      )}

      <div className="edu-grid">
        {labExperiments.map(([title, desc]) => (
          <div className="edu-card" key={title}>
            <h3>{title}</h3>
            <p>{desc}</p>
          </div>
        ))}
      </div>

      <Section title="Flujo dirigido (Emisor → Receptor)" icon={<Cable />}>
        <div className="form-section">
          {flowFields}
          <p className="mt-3 text-xs text-muted-foreground">
            A→B es direccional. Pausarlo impide el paso de tramas NFP en ese
            sentido sin cerrar los WebSockets.
          </p>
        </div>
      </Section>
      <div className="overview-grid">
        <Section title="Regla de fallo puntual (one-shot)" icon={<ShieldAlert />}>
          <div className="form-section">
            <div className="form-grid">
              <label className="field-label">
                Acción de fallo
                <select
                  data-testid="fault-type"
                  value={faultType}
                  onChange={(event) =>
                    setFaultType(event.target.value as typeof faultType)
                  }
                >
                  <option value="drop_ack">
                    Descartar siguiente ACK (drop_ack)
                  </option>
                  <option value="drop_frame">
                    Descartar siguiente trama (drop_frame)
                  </option>
                  <option value="corrupt_frame">
                    Corromper siguiente trama (corrupt_frame)
                  </option>
                </select>
              </label>
              <label className="field-label">
                Tipo de trama
                <select
                  data-testid="fault-frame-type"
                  value={frameType}
                  onChange={(event) => setFrameType(event.target.value)}
                >
                  {["DATA", "FILE_START", "FILE_CHUNK", "FILE_END"].map(
                    (item) => (
                      <option key={item}>{item}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Para DATA A→B, Descartar siguiente ACK intercepta la confirmación
              correspondiente que viaja en sentido inverso B→A.
            </p>
            <Button
              data-testid="arm-fault"
              className="mt-4"
              disabled={mutation.busy || !validFlow}
              onClick={() => void armFault()}
            >
              Activar regla puntual
            </Button>
          </div>
        </Section>
        <Section title="Pausar / restaurar enlace lógico" icon={<Cable />}>
          <div className="form-section">
            <p className="text-sm text-muted-foreground">
              La pausa y la restauración afectan exactamente al flujo lógico en
              la dirección seleccionada.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Button
                data-testid="pause-link"
                disabled={mutation.busy || !validFlow}
                onClick={() =>
                  void mutation.run(() =>
                    serverAdmin.pauseLink(source, destination),
                  )
                }
              >
                Pausar {source || "A"}→{destination || "B"}
              </Button>
              <Button
                data-testid="restore-link"
                variant="outline"
                disabled={mutation.busy || !validFlow}
                onClick={() =>
                  void mutation.run(() =>
                    serverAdmin.restoreLink(source, destination),
                  )
                }
              >
                Restaurar flujo
              </Button>
            </div>
          </div>
        </Section>
      </div>
      <Section title="Condiciones de canal (latencia, jitter, pérdida y BER)" icon={<SlidersHorizontal />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Latencia (ms, 0–5000)
              <input
                data-testid="latency"
                type="number"
                min="0"
                max="5000"
                value={latency}
                onChange={(event) => setLatency(event.target.value)}
              />
            </label>
            <label className="field-label">
              Jitter (ms, 0–2000)
              <input
                data-testid="jitter"
                type="number"
                min="0"
                max="2000"
                value={jitter}
                onChange={(event) => setJitter(event.target.value)}
              />
            </label>
            <label className="field-label">
              Pérdida de tramas (%, 0–100)
              <input
                data-testid="packet-loss"
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={packetLoss}
                onChange={(event) => setPacketLoss(event.target.value)}
              />
            </label>
            <label className="field-label">
              BER (probabilidad de error de bit, 0–1)
              <input
                data-testid="ber"
                type="number"
                min="0"
                max="1"
                step="any"
                value={ber}
                onChange={(event) => setBer(event.target.value)}
              />
            </label>
          </div>
          <Button
            data-testid="apply-condition"
            className="mt-4"
            disabled={mutation.busy || !validFlow}
            onClick={() => void setCondition()}
          >
            Aplicar condición de red
          </Button>
        </div>
      </Section>
      <Section title="Controles activos en el Servidor">
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>TIPO</th>
                <th>ID / FLUJO</th>
                <th>PARÁMETROS</th>
                <th>ESTADO</th>
                <th>ACCIÓN</th>
              </tr>
            </thead>
            <tbody>
              {data.faultRules.map((rule) => (
                <tr key={rule.id} data-testid={`fault-${rule.id}`}>
                  <td>
                    {translateFaultType(rule.type)} ({rule.type})
                  </td>
                  <td className="mono">
                    {rule.id}
                    <br />
                    {rule.source ?? "*"}→{rule.destination ?? "*"}
                  </td>
                  <td>{rule.frameType ?? "Cualquier trama"}</td>
                  <td>
                    <Badge
                      tone={rule.status === "armed" ? "warning" : "success"}
                    >
                      {translateFaultStatus(rule.status)} ({rule.status})
                    </Badge>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy || rule.status !== "armed"}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.cancelFault(rule.id),
                        )
                      }
                    >
                      <Trash2 />
                      Cancelar
                    </Button>
                  </td>
                </tr>
              ))}
              {data.pausedLinks.map((link) => (
                <tr key={`pause-${link.source}-${link.destination}`}>
                  <td>Enlace pausado</td>
                  <td className="mono">
                    {link.source ?? "*"}→{link.destination ?? "*"}
                  </td>
                  <td>Flujo lógico NFP</td>
                  <td>
                    <Badge tone="warning">pausado</Badge>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.restoreLink(
                            link.source ?? "",
                            link.destination ?? "",
                          ),
                        )
                      }
                    >
                      Restaurar
                    </Button>
                  </td>
                </tr>
              ))}
              {data.networkConditions.map((condition) => (
                <tr
                  key={condition.id}
                  data-testid={`condition-${condition.id}`}
                >
                  <td>Condición de red</td>
                  <td className="mono">
                    {condition.source ?? "*"}→{condition.destination ?? "*"}
                  </td>
                  <td>
                    {condition.latencyMs} ms ± {condition.jitterMs} ms ·{" "}
                    {condition.packetLossPercent}% pérdida · BER{" "}
                    {condition.bitErrorRate}
                  </td>
                  <td>
                    <Badge tone={condition.active ? "success" : "muted"}>
                      {condition.active ? "activa" : "inactiva"}
                    </Badge>
                  </td>
                  <td>
                    <Button
                      data-testid={`remove-condition-${condition.id}`}
                      variant="ghost"
                      size="sm"
                      disabled={mutation.busy}
                      onClick={() =>
                        void mutation.run(() =>
                          serverAdmin.deleteCondition(condition.id),
                        )
                      }
                    >
                      <Trash2 />
                      Eliminar
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.faultRules.length &&
          !data.pausedLinks.length &&
          !data.networkConditions.length && (
            <Empty>No hay controles activos configurados en el Servidor.</Empty>
          )}
      </Section>
    </>
  );
}
