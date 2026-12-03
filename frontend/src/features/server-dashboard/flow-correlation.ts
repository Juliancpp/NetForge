import type { NetworkEvent, NetworkSnapshot } from "@/types/network";

export type SequenceParticipant = "EMISOR" | "SWITCH" | "RECEPTOR";

export interface FlowDiagramStep {
  readonly id: string;
  readonly order: number;
  readonly from: SequenceParticipant;
  readonly to: SequenceParticipant;
  readonly stage: string;
  readonly title: string;
  readonly detail: string;
  readonly source: "server" | "agent" | "not_observed";
  readonly status: "observed" | "warning" | "error" | "not_observed";
  readonly timestampLabel: string;
}

export interface FlowLearningContext {
  readonly id: string;
  readonly category: "MAC_LEARNED" | "MAC_REFRESHED";
  readonly nodeId: string;
  readonly sessionId: string | null;
  readonly vlanId: number;
  readonly timestampLabel: string;
  readonly message: string;
  readonly count: number;
  readonly firstTimestampLabel: string;
  readonly lastTimestampLabel: string;
  readonly updates: readonly {
    readonly id: string;
    readonly category: "MAC_LEARNED" | "MAC_REFRESHED";
    readonly timestampLabel: string;
    readonly message: string;
  }[];
}

export interface CorrelatedTransmissionFlow {
  readonly key: string;
  readonly transmissionId: string | null;
  readonly sourceNodeId: string;
  readonly sourceMac: string;
  readonly destinationNodeId: string;
  readonly destinationMac: string;
  readonly originSessionId: string | null;
  readonly destinationSessionId: string | null;
  readonly vlanId: number;
  readonly sequenceNumber: number;
  readonly frameType: string;
  readonly state: string;
  readonly attempts: number | null;
  readonly retransmissions: number | null;
  readonly rttMs: number | null;
  readonly durationMs: number | null;
  readonly failureReason: string | null;
  readonly evidenceSources: readonly ("server" | "agent")[];
  readonly learningContext: readonly FlowLearningContext[];
  readonly steps: readonly FlowDiagramStep[];
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function eventOriginSession(event: NetworkEvent): string | null {
  return (
    asString(event.details["origin_session_id"]) ??
    asString(event.details["ingress_port"]) ??
    asString(event.details["session_id"])
  );
}

function eventSourceMac(event: NetworkEvent): string | null {
  return asString(event.details["source_mac"])?.toUpperCase() ?? null;
}

function eventDestinationMac(event: NetworkEvent): string | null {
  return asString(event.details["destination_mac"])?.toUpperCase() ?? null;
}

function resolvedFrameType(
  event: NetworkEvent,
  inferredByEventId: ReadonlyMap<string, string>,
): string | null {
  return (
    asString(event.details["frame_type"]) ??
    inferredByEventId.get(event.id) ??
    null
  );
}

function matchesForwardTuple(
  event: NetworkEvent,
  params: {
    originSessionId: string | null;
    sourceMac: string;
    destinationMac: string;
    vlanId: number;
    sequenceNumber: number;
    frameType: string;
  },
  inferredByEventId: ReadonlyMap<string, string>,
): boolean {
  const srcMac = eventSourceMac(event);
  const dstMac = eventDestinationMac(event);
  const vlan = asNumber(event.details["vlan_id"]);
  const seq = asNumber(event.details["sequence_number"]);
  const fType = resolvedFrameType(event, inferredByEventId);
  if (
    srcMac !== params.sourceMac.toUpperCase() ||
    dstMac !== params.destinationMac.toUpperCase() ||
    vlan !== params.vlanId ||
    seq !== params.sequenceNumber
  ) {
    return false;
  }
  if (fType && fType !== params.frameType) return false;
  const evSession = eventOriginSession(event);
  if (
    params.originSessionId &&
    evSession &&
    evSession !== params.originSessionId
  ) {
    return false;
  }
  return true;
}

function matchesAckTuple(
  event: NetworkEvent,
  params: {
    originSessionId: string | null;
    destinationSessionId: string | null;
    sourceMac: string;
    destinationMac: string;
    vlanId: number;
    sequenceNumber: number;
  },
  inferredByEventId: ReadonlyMap<string, string>,
): boolean {
  const srcMac = eventSourceMac(event);
  const dstMac = eventDestinationMac(event);
  const vlan = asNumber(event.details["vlan_id"]);
  const seq = asNumber(event.details["sequence_number"]);
  const fType = resolvedFrameType(event, inferredByEventId);
  if (fType !== "ACK") return false;
  if (
    srcMac !== params.destinationMac.toUpperCase() ||
    dstMac !== params.sourceMac.toUpperCase() ||
    vlan !== params.vlanId ||
    seq !== params.sequenceNumber
  ) {
    return false;
  }
  const ackOrigin = eventOriginSession(event);
  if (
    params.destinationSessionId &&
    ackOrigin &&
    ackOrigin !== params.destinationSessionId
  ) {
    return false;
  }
  const egress = event.details["egress_ports"];
  if (
    params.originSessionId &&
    Array.isArray(egress) &&
    egress.length > 0 &&
    !egress.includes(params.originSessionId)
  ) {
    return false;
  }
  return true;
}

/**
 * Correlaciona transmisiones reportadas por telemetría con eventos reales observados
 * por el Server usando (sesión, MAC origen, MAC destino, VLAN, secuencia, tipo, UUID).
 * Nunca inventa eventos faltantes ni mezcla relojes monotónicos de distintos nodos.
 */
export function buildCommunicationFlows(
  snapshot: NetworkSnapshot,
): CorrelatedTransmissionFlow[] {
  const macToNode = new Map<string, { id: string; sessionId?: string }>();
  const sessionToNode = new Map<string, { id: string; mac: string }>();
  for (const agent of snapshot.agents) {
    macToNode.set(agent.mac.toUpperCase(), {
      id: agent.id,
      ...(agent.sessionId ? { sessionId: agent.sessionId } : {}),
    });
    if (agent.sessionId) {
      sessionToNode.set(agent.sessionId, {
        id: agent.id,
        mac: agent.mac.toUpperCase(),
      });
    }
  }
  for (const report of snapshot.distributedTelemetry) {
    const mac = report.virtualMac.toUpperCase();
    if (!macToNode.has(mac)) {
      macToNode.set(mac, { id: report.nodeId, sessionId: report.sessionId });
    }
    if (!sessionToNode.has(report.sessionId)) {
      sessionToNode.set(report.sessionId, { id: report.nodeId, mac });
    }
  }

  const chronologicalServer = [...snapshot.serverEvents].reverse();
  // Los eventos FRAME_FORWARDED/FRAME_FLOODED/VLAN_DROP/FRAME_FILTERED provienen de
  // ForwardingDecision.public() y no incluyen frame_type; lo inferimos exclusivamente desde
  // el evento FRAME_RECEIVED inmediatamente anterior con idéntica tupla (sesión, MACs, VLAN, seq).
  const lastTypeByTuple = new Map<string, string>();
  const inferredByEventId = new Map<string, string>();
  for (const event of chronologicalServer) {
    const srcMac = eventSourceMac(event);
    const dstMac = eventDestinationMac(event);
    const vlan = asNumber(event.details["vlan_id"]);
    const seq = asNumber(event.details["sequence_number"]);
    if (!srcMac || !dstMac || vlan === null || seq === null) continue;
    const tupleKey = [
      eventOriginSession(event) ?? "",
      srcMac,
      dstMac,
      vlan,
      seq,
    ].join("|");
    const explicitType = asString(event.details["frame_type"]);
    if (event.category === "FRAME_RECEIVED" && explicitType) {
      lastTypeByTuple.set(tupleKey, explicitType);
    } else if (!explicitType) {
      const inferred = lastTypeByTuple.get(tupleKey);
      if (inferred) inferredByEventId.set(event.id, inferred);
    }
  }
  const flows = new Map<string, CorrelatedTransmissionFlow>();

  const buildStepsForTuple = (input: {
    key: string;
    transmissionId: string | null;
    sourceNodeId: string;
    sourceMac: string;
    destinationNodeId: string;
    destinationMac: string;
    originSessionId: string | null;
    destinationSessionId: string | null;
    vlanId: number;
    sequenceNumber: number;
    frameType: string;
    state: string;
    attempts: number | null;
    retransmissions: number | null;
    rttMs: number | null;
    durationMs: number | null;
    failureReason: string | null;
    hasAgentReport: boolean;
  }): CorrelatedTransmissionFlow => {
    const forwardEvents = chronologicalServer.filter((event) =>
      matchesForwardTuple(
        event,
        {
          originSessionId: input.originSessionId,
          sourceMac: input.sourceMac,
          destinationMac: input.destinationMac,
          vlanId: input.vlanId,
          sequenceNumber: input.sequenceNumber,
          frameType: input.frameType,
        },
        inferredByEventId,
      ),
    );

    const ackEvents = chronologicalServer.filter((event) =>
      matchesAckTuple(
        event,
        {
          originSessionId: input.originSessionId,
          destinationSessionId: input.destinationSessionId,
          sourceMac: input.sourceMac,
          destinationMac: input.destinationMac,
          vlanId: input.vlanId,
          sequenceNumber: input.sequenceNumber,
        },
        inferredByEventId,
      ),
    );

    // Inferir sesión destino real desde eventos ACK si no vino en el directorio actual
    const inferredDestSession =
      input.destinationSessionId ??
      (ackEvents[0] ? eventOriginSession(ackEvents[0]) : null);

    // Contexto de aprendizaje MAC del nodo/sesión emisora en esa VLAN.
    // El contrato real emite MAC_LEARNED/MAC_REFRESHED con session_id, node_id y vlan_id
    // (sin sequence_number, destination_mac ni transmission_id), por lo que NO puede
    // afirmarse como paso exclusivo de una sola transmisión.
    const learningEvents = chronologicalServer.filter((event) => {
        if (
          event.category !== "MAC_LEARNED" &&
          event.category !== "MAC_REFRESHED"
        ) {
          return false;
        }
        if (asNumber(event.details["vlan_id"]) !== input.vlanId) return false;
        const evSession = eventOriginSession(event);
        if (input.originSessionId) {
          return evSession === input.originSessionId;
        }
        return !evSession && event.source === input.sourceNodeId;
      });
    const learningGroups = new Map<string, FlowLearningContext>();
    for (const event of learningEvents) {
      const sessionId = eventOriginSession(event);
      const key = `${event.source}|${sessionId ?? "unknown"}|${input.vlanId}`;
      const category: "MAC_LEARNED" | "MAC_REFRESHED" =
        event.category === "MAC_LEARNED" ? "MAC_LEARNED" : "MAC_REFRESHED";
      const timestampLabel = `${event.timestamp} (reloj local del Server)`;
      const update: FlowLearningContext["updates"][number] = {
        id: event.id,
        category,
        timestampLabel,
        message: event.message,
      };
      const existing = learningGroups.get(key);
      if (existing) {
        learningGroups.set(key, {
          ...existing,
          count: existing.count + 1,
          lastTimestampLabel: timestampLabel,
          updates: [...existing.updates, update],
        });
      } else {
        learningGroups.set(key, {
          id: key,
          category,
          nodeId: event.source,
          sessionId,
          vlanId: input.vlanId,
          timestampLabel,
          message: event.message,
          count: 1,
          firstTimestampLabel: timestampLabel,
          lastTimestampLabel: timestampLabel,
          updates: [update],
        });
      }
    }
    const learningContext = [...learningGroups.values()];

    // Buscar reglas de fallo disparadas (p. ej. FAULT_ACK_DROPPED / FAULT_FRAME_CORRUPTED)
    // correlacionadas por rule_id en el flujo (Emisor -> Receptor)
    const matchingFaultRuleIds = new Set(
      snapshot.faultRules
        .filter(
          (rule) =>
            rule.status === "triggered" &&
            rule.source === input.sourceNodeId &&
            rule.destination === input.destinationNodeId &&
            (rule.frameType === null || rule.frameType === input.frameType),
        )
        .map((rule) => rule.id),
    );
    const faultEvents = chronologicalServer.filter((event) => {
      if (
        event.category !== "FAULT_ACK_DROPPED" &&
        event.category !== "FAULT_FRAME_CORRUPTED" &&
        event.category !== "FAULT_FRAME_DROPPED"
      ) {
        return false;
      }
      const ruleId = asString(event.details["rule_id"]);
      return ruleId !== null && matchingFaultRuleIds.has(ruleId);
    });

    const localAgentMatch =
      snapshot.agentIdentity?.nodeId === input.sourceNodeId ||
      snapshot.agentIdentity?.nodeId === input.destinationNodeId;
    const localCrcEvent = localAgentMatch
      ? [...snapshot.agentEvents]
          .reverse()
          .find((event) => event.category === "CRC_ERROR")
      : undefined;

    const steps: FlowDiagramStep[] = [];
    let order = 1;
    const pushStep = (
      step: Omit<FlowDiagramStep, "id" | "order">,
    ): void => {
      steps.push({
        id: `${input.key}-step-${order}`,
        order: order++,
        ...step,
      });
    };

    // 1. Envío inicial de DATA
    const firstReceived = forwardEvents.find(
      (ev) => ev.category === "FRAME_RECEIVED",
    );
    if (firstReceived || input.hasAgentReport) {
      pushStep({
        from: "EMISOR",
        to: "SWITCH",
        stage: `${input.frameType}_SENT`,
        title: `${input.frameType} enviada (seq ${input.sequenceNumber})`,
        detail: `${input.sourceNodeId} (${input.sourceMac}) envió la trama en VLAN ${input.vlanId} hacia ${input.destinationMac}.`,
        source: firstReceived ? "server" : "agent",
        status: "observed",
        timestampLabel: firstReceived
          ? `${firstReceived.timestamp} (reloj local del Server)`
          : "Reportado por telemetría del Agent (reloj local propio)",
      });
    } else {
      pushStep({
        from: "EMISOR",
        to: "SWITCH",
        stage: `${input.frameType}_SENT`,
        title: `${input.frameType} enviada: no observada`,
        detail:
          "No existe registro del envío inicial en la ventana actual del servidor ni reporte del agente.",
        source: "not_observed",
        status: "not_observed",
        timestampLabel: "No observado",
      });
    }

    // 2. Decisión de conmutación (FLOOD / FORWARD / VLAN_DROP / FILTER)
    const decisionEvent = forwardEvents.find(
      (ev) =>
        ev.category === "FRAME_FORWARDED" ||
        ev.category === "FRAME_FLOODED" ||
        ev.category === "VLAN_DROP" ||
        ev.category === "FRAME_FILTERED",
    );
    if (decisionEvent) {
      const isFlood = decisionEvent.category === "FRAME_FLOODED";
      const isVlanDrop = decisionEvent.category === "VLAN_DROP";
      const isFiltered = decisionEvent.category === "FRAME_FILTERED";
      pushStep({
        from: "SWITCH",
        to: isVlanDrop || isFiltered ? "SWITCH" : "RECEPTOR",
        stage: decisionEvent.category,
        title: isFlood
          ? "FLOOD en VLAN (MAC destino desconocida)"
          : isVlanDrop
            ? "Descartada por aislamiento VLAN"
            : isFiltered
              ? "Trama filtrada por el switch"
              : "FORWARD unicast hacia el receptor",
        detail: isFlood
          ? `La MAC ${input.destinationMac} no estaba aprendida; el switch inundó los puertos de VLAN ${input.vlanId}.`
          : isVlanDrop
            ? `El destino pertenece a una VLAN distinta de VLAN ${input.vlanId}; no se reenvió.`
            : isFiltered
              ? "El switch filtró la trama antes de entregarla."
              : `La MAC ${input.destinationMac} figuraba en la tabla MAC; envío selectivo al puerto destino.`,
        source: "server",
        status: isVlanDrop ? "error" : isFlood ? "warning" : "observed",
        timestampLabel: `${decisionEvent.timestamp} (reloj local del Server)`,
      });
    } else {
      pushStep({
        from: "SWITCH",
        to: "RECEPTOR",
        stage: "SWITCHING_NOT_OBSERVED",
        title: "Decisión de conmutación: no observada",
        detail:
          "El evento de reenvío ya salió del búfer de eventos recientes del Server.",
        source: "not_observed",
        status: "not_observed",
        timestampLabel: "No observado",
      });
    }

    // 4. Corrupción CRC / Descarte por fallo si existe evidencia real
    const corruptedEvent = faultEvents.find(
      (ev) => ev.category === "FAULT_FRAME_CORRUPTED",
    );
    if (corruptedEvent || localCrcEvent) {
      pushStep({
        from: "SWITCH",
        to: "RECEPTOR",
        stage: "CRC_ERROR",
        title: "Error de integridad CRC32",
        detail: corruptedEvent
          ? "El servidor corrompió un bit del payload (fallo simulado); el receptor descarta la trama sin enviar ACK."
          : `El agente local registró CRC_ERROR (${localCrcEvent?.message ?? ""}).`,
        source: corruptedEvent ? "server" : "agent",
        status: "error",
        timestampLabel: corruptedEvent
          ? `${corruptedEvent.timestamp} (reloj local del Server)`
          : `${localCrcEvent?.timestamp ?? ""} (reloj local del Agent)`,
      });
    }

    // 5. Recepción en destino (inferida únicamente si se observó ACK o si es agente local)
    const firstAckForward = ackEvents.find(
      (ev) =>
        ev.category === "FRAME_RECEIVED" ||
        ev.category === "FRAME_FORWARDED" ||
        ev.category === "FRAME_FLOODED",
    );
    if (decisionEvent?.category === "VLAN_DROP") {
      pushStep({
        from: "RECEPTOR",
        to: "RECEPTOR",
        stage: "NOT_DELIVERED_VLAN",
        title: "DATA no recibida por el receptor",
        detail:
          "El aislamiento VLAN impidió que la trama alcanzara al nodo receptor.",
        source: "server",
        status: "error",
        timestampLabel: `${decisionEvent.timestamp} (reloj local del Server)`,
      });
    } else if (firstAckForward) {
      pushStep({
        from: "RECEPTOR",
        to: "RECEPTOR",
        stage: "DATA_RECEIVED",
        title: "DATA recibida y validada por el receptor",
        detail: `${input.destinationNodeId} verificó destino, VLAN ${input.vlanId} y CRC32, y generó el ACK de respuesta.`,
        source: "server",
        status: "observed",
        timestampLabel: `${firstAckForward.timestamp} (reloj local del Server al recibir ACK)`,
      });
    } else {
      pushStep({
        from: "RECEPTOR",
        to: "RECEPTOR",
        stage: "DATA_RECEIVED_NOT_OBSERVED",
        title: "Recepción en aplicación: no observada",
        detail:
          "Los contratos del Server no reciben confirmación directa de lectura de aplicación sin observar un ACK de retorno.",
        source: "not_observed",
        status: "not_observed",
        timestampLabel: "No observado",
      });
    }

    // 6. ACK generado / perdido / recibido
    const ackDroppedEvent = faultEvents.find(
      (ev) => ev.category === "FAULT_ACK_DROPPED",
    );
    if (ackDroppedEvent) {
      pushStep({
        from: "RECEPTOR",
        to: "SWITCH",
        stage: "ACK_LOST",
        title: "ACK generado y descartado en tránsito",
        detail:
          "El servidor interceptó el ACK (FAULT_ACK_DROPPED) antes de reenviarlo al emisor.",
        source: "server",
        status: "warning",
        timestampLabel: `${ackDroppedEvent.timestamp} (reloj local del Server)`,
      });
    }

    // 7. Timeout y retransmisiones si hay evidencia real
    const forwardAttemptsInServer = forwardEvents.filter(
      (ev) => ev.category === "FRAME_RECEIVED",
    );
    const retryCount = input.retransmissions ?? Math.max(0, forwardAttemptsInServer.length - 1);
    if (retryCount > 0 || forwardAttemptsInServer.length > 1) {
      const retryServerEvent = forwardAttemptsInServer[1];
      pushStep({
        from: "EMISOR",
        to: "SWITCH",
        stage: "RETRANSMISSION",
        title: `Timeout ACK y retransmisión (${retryCount} reintento${retryCount === 1 ? "" : "s"})`,
        detail:
          "Al vencer el temporizador Stop-and-Wait ARQ sin ACK válido, el emisor reenvió los mismos bytes.",
        source: retryServerEvent ? "server" : "agent",
        status: "warning",
        timestampLabel: retryServerEvent
          ? `${retryServerEvent.timestamp} (reloj local del Server)`
          : "Reportado por telemetría del Agent (reloj local propio)",
      });
    }

    // 8. ACK final entregado al emisor
    const deliveredAck = ackEvents
      .filter((ev) => ev.category === "FRAME_FORWARDED" || ev.category === "FRAME_FLOODED")
      .at(-1);
    if (deliveredAck) {
      pushStep({
        from: "RECEPTOR",
        to: "EMISOR",
        stage: "ACK_RECEIVED",
        title: "ACK reenviado al emisor",
        detail: `El switch reenvió el ACK de ${input.destinationNodeId} hacia ${input.sourceNodeId} (seq ${input.sequenceNumber}).`,
        source: "server",
        status: "observed",
        timestampLabel: `${deliveredAck.timestamp} (reloj local del Server)`,
      });
    }

    // 9. Estado terminal reportado por el Agent emisor
    const upperState = input.state.toUpperCase();
    if (upperState === "DELIVERED") {
      pushStep({
        from: "EMISOR",
        to: "EMISOR",
        stage: "DELIVERED",
        title: "Entrega confirmada (DELIVERED)",
        detail: `${input.sourceNodeId} validó el ACK de la sesión destino.${input.rttMs !== null ? ` RTT medido: ${input.rttMs.toFixed(2)} ms.` : ""}`,
        source: "agent",
        status: "observed",
        timestampLabel: "Reportado por telemetría del Agent emisor (reloj local propio)",
      });
    } else if (upperState === "FAILED") {
      pushStep({
        from: "EMISOR",
        to: "EMISOR",
        stage: "FAILED",
        title: "Entrega fallida (FAILED)",
        detail: input.failureReason
          ? `Motivo reportado por el agente: ${input.failureReason}.`
          : "La transmisión terminó en estado fallido.",
        source: "agent",
        status: "error",
        timestampLabel: "Reportado por telemetría del Agent emisor (reloj local propio)",
      });
    } else if (!input.hasAgentReport) {
      pushStep({
        from: "EMISOR",
        to: "EMISOR",
        stage: "TERMINAL_NOT_OBSERVED",
        title: "Confirmación ARQ en emisor: no observada",
        detail:
          "El Server observa el tráfico en tránsito, pero el estado terminal ARQ depende del reporte de telemetría del Agent emisor.",
        source: "not_observed",
        status: "not_observed",
        timestampLabel: "No observado",
      });
    }

    const sources: Array<"server" | "agent"> = [];
    if (forwardEvents.length > 0 || ackEvents.length > 0 || faultEvents.length > 0) {
      sources.push("server");
    }
    if (input.hasAgentReport) {
      sources.push("agent");
    }

    return {
      key: input.key,
      transmissionId: input.transmissionId,
      sourceNodeId: input.sourceNodeId,
      sourceMac: input.sourceMac,
      destinationNodeId: input.destinationNodeId,
      destinationMac: input.destinationMac,
      originSessionId: input.originSessionId,
      destinationSessionId: inferredDestSession,
      vlanId: input.vlanId,
      sequenceNumber: input.sequenceNumber,
      frameType: input.frameType,
      state: input.state,
      attempts: input.attempts,
      retransmissions: input.retransmissions,
      rttMs: input.rttMs,
      durationMs: input.durationMs,
      failureReason: input.failureReason,
      evidenceSources: sources,
      learningContext,
      steps,
    };
  };

  // 1. Indexar primero transmisiones con UUID reportadas por telemetría del emisor
  for (const item of snapshot.distributedTransmissions) {
    const srcNode =
      sessionToNode.get(item.originSessionId)?.id ??
      macToNode.get(item.sourceMac.toUpperCase())?.id ??
      item.reportingNodeId;
    const dstInfo = macToNode.get(item.destinationMac.toUpperCase());
    const dstNode = dstInfo?.id ?? item.destinationMac;
    const key = [
      item.originSessionId,
      item.sourceMac.toUpperCase(),
      item.destinationMac.toUpperCase(),
      item.vlan,
      item.sequence,
      item.frameType,
    ].join("|");
    flows.set(
      key,
      buildStepsForTuple({
        key,
        transmissionId: item.id,
        sourceNodeId: srcNode,
        sourceMac: item.sourceMac.toUpperCase(),
        destinationNodeId: dstNode,
        destinationMac: item.destinationMac.toUpperCase(),
        originSessionId: item.originSessionId,
        destinationSessionId: dstInfo?.sessionId ?? null,
        vlanId: item.vlan,
        sequenceNumber: item.sequence,
        frameType: item.frameType,
        state: item.state,
        attempts: item.attempts,
        retransmissions: item.retransmissions,
        rttMs: item.rttMs,
        durationMs: item.durationMs,
        failureReason: item.failureReason,
        hasAgentReport: true,
      }),
    );
  }

  // 2. Complementar con tramas DATA observadas por Server que aún no tienen reporte de telemetría
  for (const event of snapshot.serverEvents) {
    if (event.category !== "FRAME_RECEIVED") continue;
    const fType = asString(event.details["frame_type"]);
    if (!fType || fType === "ACK") continue;
    const srcMac = eventSourceMac(event);
    const dstMac = eventDestinationMac(event);
    const vlan = asNumber(event.details["vlan_id"]);
    const seq = asNumber(event.details["sequence_number"]);
    const originSession = eventOriginSession(event);
    if (!srcMac || !dstMac || vlan === null || seq === null) continue;
    const key = [
      originSession ?? "unknown",
      srcMac,
      dstMac,
      vlan,
      seq,
      fType,
    ].join("|");
    if (flows.has(key)) continue;

    const srcNode =
      (originSession ? sessionToNode.get(originSession)?.id : null) ??
      macToNode.get(srcMac)?.id ??
      (event.source !== "Server" ? event.source : srcMac);
    const dstInfo = macToNode.get(dstMac);
    const dstNode = dstInfo?.id ?? dstMac;

    flows.set(
      key,
      buildStepsForTuple({
        key,
        transmissionId: null,
        sourceNodeId: srcNode,
        sourceMac: srcMac,
        destinationNodeId: dstNode,
        destinationMac: dstMac,
        originSessionId: originSession,
        destinationSessionId: dstInfo?.sessionId ?? null,
        vlanId: vlan,
        sequenceNumber: seq,
        frameType: fType,
        state: "OBSERVED_AT_SERVER",
        attempts: null,
        retransmissions: null,
        rttMs: null,
        durationMs: null,
        failureReason: null,
        hasAgentReport: false,
      }),
    );
  }

  return [...flows.values()];
}
