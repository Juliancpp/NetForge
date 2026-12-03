import { useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import {
  Badge,
  Empty,
  Notice,
  PageHeading,
  Section,
} from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { translateTransmissionState } from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import {
  buildCommunicationFlows,
  type CorrelatedTransmissionFlow,
  type FlowDiagramStep,
  type SequenceParticipant,
} from "./flow-correlation";

function sourceBadge(step: FlowDiagramStep) {
  if (step.source === "server") {
    return (
      <Badge tone="cyan" key="src">
        Observado por Server
      </Badge>
    );
  }
  if (step.source === "agent") {
    return (
      <Badge tone="violet" key="src">
        Reportado por Agent
      </Badge>
    );
  }
  return (
    <Badge tone="muted" key="src">
      No observado
    </Badge>
  );
}

function stepToneColor(step: FlowDiagramStep) {
  if (step.stage.includes("CRC") || step.stage.includes("DROP") || step.status === "error")
    return "var(--destructive)";
  if (step.stage === "RETRANSMISSION" || step.stage === "ACK_LOST")
    return "var(--warning)";
  if (step.stage === "FRAME_FLOODED") return "oklch(0.82 0.17 95)";
  if (step.stage.includes("ACK") || step.stage === "DELIVERED")
    return "var(--success)";
  switch (step.status) {
    case "warning":
      return "var(--warning)";
    case "not_observed":
      return "var(--muted-foreground)";
    default:
      return "var(--primary)";
  }
}

function arrowGeometry(
  from: SequenceParticipant,
  to: SequenceParticipant,
): {
  gridColumn: string;
  direction: "right" | "left" | "self";
} {
  if (from === to) {
    if (from === "EMISOR") return { gridColumn: "1 / 2", direction: "self" };
    if (from === "SWITCH") return { gridColumn: "2 / 3", direction: "self" };
    return { gridColumn: "3 / 4", direction: "self" };
  }
  if (from === "EMISOR" && to === "SWITCH")
    return { gridColumn: "1 / 3", direction: "right" };
  if (from === "SWITCH" && to === "RECEPTOR")
    return { gridColumn: "2 / 4", direction: "right" };
  if (from === "RECEPTOR" && to === "SWITCH")
    return { gridColumn: "2 / 4", direction: "left" };
  if (from === "SWITCH" && to === "EMISOR")
    return { gridColumn: "1 / 3", direction: "left" };
  return {
    gridColumn: "1 / 4",
    direction: from === "EMISOR" ? "right" : "left",
  };
}

function statusBadgeTone(state: string) {
  if (state === "DELIVERED" || state === "Delivered") return "success" as const;
  if (state === "FAILED" || state === "Failed") return "error" as const;
  if (state === "RETRANSMITTING" || state === "Retransmitting")
    return "warning" as const;
  return "cyan" as const;
}

export function CommunicationFlowScreen() {
  const liveSnapshot = useNetwork();
  const [visualPaused, setVisualPaused] = useState(false);
  const [frozenSnapshot, setFrozenSnapshot] = useState(liveSnapshot);

  useEffect(() => {
    if (!visualPaused) {
      setFrozenSnapshot(liveSnapshot);
    }
  }, [liveSnapshot, visualPaused]);

  const activeSnapshot = visualPaused ? frozenSnapshot : liveSnapshot;
  const flows = useMemo(
    () => buildCommunicationFlows(activeSnapshot),
    [activeSnapshot],
  );

  const [senderFilter, setSenderFilter] = useState("ALL");
  const [receiverFilter, setReceiverFilter] = useState("ALL");
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [visibleStepCount, setVisibleStepCount] = useState<number | null>(null);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [learningPage, setLearningPage] = useState(0);

  const senderOptions = useMemo(
    () => [...new Set(flows.map((flow) => flow.sourceNodeId))].sort(),
    [flows],
  );
  const receiverOptions = useMemo(
    () => [...new Set(flows.map((flow) => flow.destinationNodeId))].sort(),
    [flows],
  );

  const filteredFlows = useMemo(
    () =>
      flows.filter((flow) => {
        if (senderFilter !== "ALL" && flow.sourceNodeId !== senderFilter)
          return false;
        if (receiverFilter !== "ALL" && flow.destinationNodeId !== receiverFilter)
          return false;
        return true;
      }),
    [flows, receiverFilter, senderFilter],
  );

  const activeFlow: CorrelatedTransmissionFlow | null = useMemo(() => {
    if (filteredFlows.length === 0) return null;
    const match = filteredFlows.find((item) => item.key === selectedKey);
    return match ?? filteredFlows[0] ?? null;
  }, [filteredFlows, selectedKey]);

  useEffect(() => {
    setVisibleStepCount(null);
    setAutoPlaying(false);
    setLearningPage(0);
  }, [activeFlow?.key]);

  useEffect(() => {
    if (!autoPlaying || !activeFlow) return;
    const total = activeFlow.steps.length;
    const current = visibleStepCount ?? 1;
    if (current >= total) {
      setAutoPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setVisibleStepCount((prev) => {
        const next = (prev ?? 1) + 1;
        return next > total ? total : next;
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [activeFlow, autoPlaying, visibleStepCount]);

  const displayedSteps = useMemo(() => {
    if (!activeFlow) return [];
    if (visibleStepCount === null) return activeFlow.steps;
    return activeFlow.steps.slice(0, visibleStepCount);
  }, [activeFlow, visibleStepCount]);

  const currentStepLimit = activeFlow
    ? (visibleStepCount ?? activeFlow.steps.length)
    : 0;

  return (
    <>
      <PageHeading
        title="Flujo de comunicación NFP"
        description="Seguimiento paso a paso entre emisor, switch lógico NetForge y receptor correlacionado con eventos reales por sesión, MAC, VLAN, secuencia y tipo de trama."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={visualPaused ? "warning" : "success"}>
              {visualPaused ? "Vista en pausa" : "Seguimiento en vivo"}
            </Badge>
            <Button
              variant="secondary"
              onClick={() => {
                if (!visualPaused) setFrozenSnapshot(liveSnapshot);
                setVisualPaused((prev) => !prev);
              }}
            >
              {visualPaused ? <Play size={14} /> : <Pause size={14} />}
              {visualPaused ? "Reanudar vivo" : "Pausar vista"}
            </Button>
          </div>
        }
      />

      {visualPaused && (
        <Notice>
          <ShieldAlert size={16} />
          Visualización en pausa para inspección docente: el switch NetForge y
          los agentes continúan operando en tiempo real.
        </Notice>
      )}

      {activeSnapshot.connectivity.serverError && (
        <Notice>{activeSnapshot.connectivity.serverError}</Notice>
      )}

      <div className="toolbar">
        <label className="field-label">
          Emisor
          <select
            aria-label="Filtrar emisor del flujo"
            value={senderFilter}
            onChange={(e) => setSenderFilter(e.target.value)}
          >
            <option value="ALL">Todos los emisores</option>
            {senderOptions.map((node) => (
              <option key={node} value={node}>
                {node}
              </option>
            ))}
          </select>
        </label>

        <label className="field-label">
          Receptor
          <select
            aria-label="Filtrar receptor del flujo"
            value={receiverFilter}
            onChange={(e) => setReceiverFilter(e.target.value)}
          >
            <option value="ALL">Todos los receptores</option>
            {receiverOptions.map((node) => (
              <option key={node} value={node}>
                {node}
              </option>
            ))}
          </select>
        </label>

        <label className="field-label min-w-[260px] flex-1">
          Transmisión correlacionada
          <select
            aria-label="Seleccionar transmisión"
            value={activeFlow?.key ?? ""}
            onChange={(e) => setSelectedKey(e.target.value)}
          >
            {filteredFlows.length === 0 ? (
              <option value="">Sin transmisiones registradas</option>
            ) : (
              filteredFlows.map((flow) => (
                <option key={flow.key} value={flow.key}>
                  Seq #{flow.sequenceNumber} · {flow.sourceNodeId} →{" "}
                  {flow.destinationNodeId} · VLAN {flow.vlanId} ·{" "}
                  {translateTransmissionState(flow.state)}
                </option>
              ))
            )}
          </select>
        </label>
      </div>

      {!activeFlow ? (
        <Section
          title="Diagrama de secuencia NFP"
          icon={<GitBranch />}
        >
          <Empty>
            Aún no hay transmisiones registradas para correlacionar. Envía un
            mensaje desde el Aula interactiva o desde un agente y observa cómo
            el servidor y los agentes reportan cada etapa real.
          </Empty>
        </Section>
      ) : (
        <>
          <div className="classroom-metrics">
            <div>
              <span>Secuencia / Tipo</span>
              <strong>
                #{activeFlow.sequenceNumber} ({activeFlow.frameType})
              </strong>
            </div>
            <div>
              <span>Estado de entrega</span>
              <strong>
                {translateTransmissionState(activeFlow.state)} ({activeFlow.state})
              </strong>
            </div>
            <div>
              <span>VLAN lógica</span>
              <strong>VLAN {activeFlow.vlanId}</strong>
            </div>
            <div>
              <span>Intentos / Retransmisiones</span>
              <strong>
                {activeFlow.attempts ?? "No observado"} /{" "}
                {activeFlow.retransmissions ?? "No observado"}
              </strong>
            </div>
            <div>
              <span>RTT / Duración</span>
              <strong>
                {activeFlow.rttMs !== null
                  ? `${activeFlow.rttMs.toFixed(1)} ms`
                  : "No disponible"}{" "}
                /{" "}
                {activeFlow.durationMs !== null
                  ? `${activeFlow.durationMs.toFixed(1)} ms`
                  : "No disponible"}
              </strong>
            </div>
            <div>
              <span>Sesión origen → destino</span>
              <strong>
                {activeFlow.originSessionId ?? "No observado"} →{" "}
                {activeFlow.destinationSessionId ?? "No observado"}
              </strong>
            </div>
          </div>

          <Section
            title="Diagrama de secuencia: Emisor | Switch NetForge | Receptor"
            icon={<GitBranch />}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={currentStepLimit <= 1}
                  onClick={() => {
                    setAutoPlaying(false);
                    setVisibleStepCount((prev) =>
                      Math.max(
                        1,
                        (prev ?? activeFlow.steps.length) - 1,
                      ),
                    );
                  }}
                >
                  <ChevronLeft size={14} /> Anterior
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={currentStepLimit >= activeFlow.steps.length}
                  onClick={() => {
                    setAutoPlaying(false);
                    setVisibleStepCount((prev) =>
                      Math.min(
                        activeFlow.steps.length,
                        (prev ?? activeFlow.steps.length) + 1,
                      ),
                    );
                  }}
                >
                  Siguiente <ChevronRight size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (autoPlaying) {
                      setAutoPlaying(false);
                      return;
                    }
                    setVisibleStepCount(1);
                    setAutoPlaying(true);
                  }}
                >
                  {autoPlaying ? <Pause size={14} /> : <Play size={14} />}
                  {autoPlaying ? "Detener pasos" : "Reproducir pasos"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setAutoPlaying(false);
                    setVisibleStepCount(null);
                  }}
                >
                  <RotateCcw size={14} /> Ver todo ({activeFlow.steps.length})
                </Button>
              </div>
            }
          >
            <div className="p-4">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={statusBadgeTone(activeFlow.state)}>
                    {translateTransmissionState(activeFlow.state)}
                  </Badge>
                  <span>
                    MAC {activeFlow.sourceMac} → {activeFlow.destinationMac}
                  </span>
                  {activeFlow.transmissionId && (
                    <span className="mono">
                      UUID {activeFlow.transmissionId}
                    </span>
                  )}
                </div>
                <span>
                  Mostrando {displayedSteps.length} de {activeFlow.steps.length}{" "}
                  etapas
                </span>
              </div>

              {activeFlow.failureReason && (
                <p className="mb-4 text-xs text-destructive">
                  Motivo reportado: {activeFlow.failureReason}
                </p>
              )}

              <div
                className="mb-4 rounded-md border border-border bg-background/60 p-3 text-xs"
                data-testid="flow-learning-context"
              >
                <div className="font-semibold text-foreground">
                  Contexto de aprendizaje MAC de la sesión / nodo
                </div>
                {activeFlow.learningContext.length > 0 ? (
                  <details className="mt-2" data-testid="flow-learning-details">
                    <summary className="cursor-pointer text-muted-foreground">
                      {activeFlow.learningContext.reduce(
                        (total, item) => total + item.count,
                        0,
                      )}{" "}
                      eventos agrupados en {activeFlow.learningContext.length}{" "}
                      sesión(es). Ver detalles
                    </summary>
                    <ul className="mt-3 space-y-2">
                      {activeFlow.learningContext
                        .slice(learningPage * 5, learningPage * 5 + 5)
                        .map((ctx) => (
                          <li key={ctx.id} className="rounded border border-border p-2 text-muted-foreground">
                            <div>
                              <Badge tone={ctx.category === "MAC_LEARNED" ? "success" : "cyan"}>
                                {ctx.count} actualizaciones
                              </Badge>{" "}
                              <span className="mono">{ctx.nodeId}</span> · VLAN {ctx.vlanId}
                              {ctx.sessionId ? ` · sesión ${ctx.sessionId}` : ""}
                            </div>
                            <div className="mt-1 text-[10px]">
                              Primera: {ctx.firstTimestampLabel}<br />
                              Última: {ctx.lastTimestampLabel}
                            </div>
                            <details className="mt-2">
                              <summary className="cursor-pointer">Eventos originales</summary>
                              <ol className="mt-1 max-h-48 overflow-auto pl-4">
                                {ctx.updates.map((update) => (
                                  <li key={update.id}>
                                    {update.category} · {update.timestampLabel}
                                  </li>
                                ))}
                              </ol>
                            </details>
                          </li>
                        ))}
                    </ul>
                    {activeFlow.learningContext.length > 5 && (
                      <div className="mt-3 flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={learningPage === 0}
                          onClick={() => setLearningPage((page) => Math.max(0, page - 1))}
                        >
                          Anterior
                        </Button>
                        <span className="text-[10px]">
                          Página {learningPage + 1} de {Math.ceil(activeFlow.learningContext.length / 5)}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={(learningPage + 1) * 5 >= activeFlow.learningContext.length}
                          onClick={() => setLearningPage((page) => page + 1)}
                        >
                          Siguiente
                        </Button>
                      </div>
                    )}
                  </details>
                ) : (
                  <p className="mt-1 text-muted-foreground">
                    Sin eventos MAC_LEARNED / MAC_REFRESHED en la ventana actual
                    para esta sesión y VLAN.
                  </p>
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Nota: el servidor emite MAC_LEARNED/MAC_REFRESHED con{" "}
                  <code>session_id</code>, <code>node_id</code> y{" "}
                  <code>vlan_id</code>, sin <code>sequence_number</code> ni{" "}
                  <code>destination_mac</code>, por lo que se presenta como
                  contexto de la sesión y no como etapa confirmada de una
                  trama única.
                </p>
              </div>

              <div className="sequence">
                <div className="sequence-head">
                  <div>
                    <strong>Emisor</strong>
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      {activeFlow.sourceNodeId}
                    </div>
                  </div>
                  <div>
                    <strong>Switch NetForge</strong>
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      Switching lógico NFP · VLAN {activeFlow.vlanId}
                    </div>
                  </div>
                  <div>
                    <strong>Receptor</strong>
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      {activeFlow.destinationNodeId}
                    </div>
                  </div>
                </div>

                {displayedSteps.map((step) => {
                  const geom = arrowGeometry(step.from, step.to);
                  const stroke = stepToneColor(step);
                  return (
                    <div key={step.id} className="flow-step-row">
                      <div className="sequence-row">
                        <div
                          className={`sequence-arrow flow-arrow ${geom.direction}`}
                          style={{
                            gridColumn: geom.gridColumn,
                            color: stroke,
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            <span className="font-semibold">{step.title}</span>
                            {sourceBadge(step)}
                          </div>
                          <div className="mt-1 text-[10px] text-foreground">
                            {step.detail}
                          </div>
                          <div className="mt-1 text-[9px] text-muted-foreground">
                            {step.timestampLabel}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                Nota de observabilidad: los tiempos monotónicos (`t+...s`)
                pertenecen al reloj local de cada dispositivo y nunca se mezclan
                como reloj global sincronizado. Cuando un cliente receptor no
                reporta telemetría de recepción o una falla ocurrió fuera de la
                observación directa, se muestra explícitamente como{" "}
                <strong>No observado</strong> sin inventar eventos.
              </p>
            </div>
          </Section>
        </>
      )}
    </>
  );
}
