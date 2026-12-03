import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  buildTopologyGraph,
  extractLatestFrameActivity,
  vlanColor,
} from "@/components/topology/topology-model";
import { PersistenceHealth } from "@/components/workspace/persistence-health";
import { buildCommunicationFlows } from "@/features/server-dashboard/flow-correlation";
import { renderErrorPage } from "@/lib/error-page";
import {
  EVENT_DICTIONARY,
  describeEventCategory,
  translateBackendError,
  translateClientType,
  translateConnectionState,
  translateEventCategory,
  translateFaultStatus,
  translateFaultType,
  translateForwardingDecision,
  translateNodeStatus,
  translateSeverity,
  translateTelemetryStatus,
  translateTransferStatus,
  translateTransmissionState,
} from "@/lib/i18n/es";
import {
  FrameType,
  crc32,
  encodeAckPayload,
  encodeForwardingEnvelope,
  encodeFrame,
  macToBytes,
} from "@/lib/nfp";
import {
  inspectNfpWireBytes,
  parseNfpFrameLayout,
} from "@/lib/nfp/frame-layout";
import { createMockSnapshot } from "@/services/mock/fixtures";
import type {
  Agent,
  AgentFrameView,
  NetworkEvent,
  NetworkSnapshot,
} from "@/types/network";

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeBaseSnapshot(): NetworkSnapshot {
  const base = createMockSnapshot();
  return {
    ...base,
    agents: [],
    serverEvents: [],
    events: [],
    agentEvents: [],
    distributedTelemetry: [],
    distributedTransmissions: [],
    distributedTransfers: [],
    faultRules: [],
    pausedLinks: [],
    networkConditions: [],
  };
}

describe("Edición Educativa en Español", () => {
  it("traduce categorías de eventos reales sin alterar sus códigos internos", () => {
    expect(translateEventCategory("MAC_LEARNED")).toBe(
      "Dirección MAC aprendida",
    );
    expect(translateEventCategory("FRAME_RECEIVED")).toBe("Trama recibida");
    expect(translateEventCategory("FRAME_FORWARDED")).toBe("Trama reenviada");
    expect(translateEventCategory("FRAME_FLOODED")).toBe("Inundación de trama");
    expect(translateEventCategory("VLAN_DROP")).toBe(
      "Trama descartada por aislamiento VLAN",
    );
    expect(translateEventCategory("RETRANSMISSION")).toBe("Retransmisión");
    expect(translateEventCategory("CRC_ERROR")).toBe(
      "Error de integridad CRC",
    );
    expect(translateEventCategory("CUSTOM_UNKNOWN_CODE")).toBe(
      "CUSTOM_UNKNOWN_CODE",
    );
    expect(describeEventCategory("MAC_LEARNED")).toContain("switch lógico NFP");
    expect(Object.keys(EVENT_DICTIONARY).length).toBeGreaterThanOrEqual(25);
  });

  it("traduce estados de conexión, transmisión, fallos y errores HTTP", () => {
    expect(translateConnectionState("CONNECTED")).toBe("Conectado");
    expect(translateNodeStatus("online")).toBe("En línea");
    expect(translateClientType("browser")).toBe("Navegador");
    expect(translateClientType("native")).toBe("Nativo (Python)");
    expect(translateTransmissionState("WAITING_ACK")).toBe(
      "Esperando confirmación",
    );
    expect(translateTransmissionState("DELIVERED")).toBe("Entregado");
    expect(translateTransferStatus("TRANSFERRING")).toBe("Transfiriendo");
    expect(translateTelemetryStatus("STALE")).toBe("Desactualizada");
    expect(translateSeverity("error")).toBe("Error");
    expect(translateFaultType("drop_ack")).toBe("Descartar siguiente ACK");
    expect(translateFaultStatus("armed")).toBe("Armada");
    expect(translateForwardingDecision("FORWARD")).toBe(
      "Reenvío selectivo (FORWARD)",
    );
    expect(
      translateBackendError("Backend returned HTTP 409."),
    ).toContain("HTTP 409");
  });

  it("renderiza el documento de error estático con lang='es'", () => {
    const html = renderErrorPage();
    expect(html).toContain('<html lang="es">');
    expect(html).toContain("No se pudo cargar esta página");
  });

  it("representa la salud de persistencia SQLite separada de la tabla MAC en memoria", () => {
    const { rerender } = render(
      <PersistenceHealth
        scope="Servidor"
        testScope="server"
        value={{
          enabled: true,
          available: true,
          queueDepth: 2,
          queueCapacity: 100,
          recordsWritten: 45,
          recordsDropped: 0,
          writeErrors: 0,
          lastSuccessfulWrite: "2026-12-02T05:00:00Z",
        }}
      />,
    );
    expect(screen.getByTestId("server-persistence-health")).toBeInTheDocument();
    expect(screen.getByText("Saludable")).toBeInTheDocument();
    expect(
      screen.getByText(/separada de la tabla MAC en memoria/i),
    ).toBeInTheDocument();

    rerender(
      <PersistenceHealth
        scope="Servidor"
        testScope="server"
        value={{
          enabled: true,
          available: true,
          queueDepth: 95,
          queueCapacity: 100,
          recordsWritten: 10,
          recordsDropped: 3,
          writeErrors: 1,
          lastSuccessfulWrite: null,
        }}
      />,
    );
    expect(screen.getByText("Degradada")).toBeInTheDocument();
  });

  it("mantiene reglas CSS responsivas para secuencia, barra NFP y vista móvil", () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const cssPath = path.resolve(currentDir, "../styles.css");
    const stylesCss = fs.readFileSync(cssPath, "utf8");
    expect(stylesCss).toContain(".nfp-bar");
    expect(stylesCss).toContain(".sequence-row");
    expect(stylesCss).toContain(".classroom-metrics");
    expect(stylesCss).toContain("@media(max-width:700px)");
  });
});

describe("Topología lógica NFP y actividad real", () => {
  const agents: Agent[] = [
    {
      id: "BROWSER-Ana",
      hostname: "BROWSER-Ana",
      ip: "192.168.1.25",
      mac: "02:4E:46:10:00:01",
      vlan: 10,
      status: "online",
      heartbeat: "t+10.000s",
      duration: "desde t+1.000s",
      sessionId: "11111111-1111-4111-8111-111111111111",
      clientType: "browser",
    },
    {
      id: "NATIVE-01",
      hostname: "NATIVE-01",
      ip: "192.168.1.30",
      mac: "02:4E:46:20:00:02",
      vlan: 20,
      status: "online",
      heartbeat: "t+11.000s",
      duration: "desde t+2.000s",
      sessionId: "22222222-2222-4222-8222-222222222222",
      clientType: "native",
    },
  ];

  it("distingue AP físico declarado, Switch NetForge y clientes por VLAN sin inventar tráfico", () => {
    expect(extractLatestFrameActivity([], agents)).toBeNull();

    const graph = buildTopologyGraph({
      agents,
      pausedLinks: [],
      networkConditions: [],
      apName: "TP-Link_Lab_AP",
      activeActivity: null,
    });

    const ap = graph.nodes.find((n) => n.data.kind === "ap");
    const server = graph.nodes.find((n) => n.data.kind === "server");
    const browserNode = graph.nodes.find((n) => n.id === "BROWSER-Ana");
    const nativeNode = graph.nodes.find((n) => n.id === "NATIVE-01");

    expect(ap?.data.apName).toBe("TP-Link_Lab_AP");
    expect(server?.data.stats).toEqual({
      total: 2,
      online: 2,
      browser: 1,
      native: 1,
    });
    expect(browserNode).toBeDefined();
    expect(nativeNode).toBeDefined();
    expect(vlanColor(10).stroke).not.toBe(vlanColor(20).stroke);

    const physicalEdge = graph.edges.find((e) => e.id === "physical-wlan-ap");
    const logicalEdge = graph.edges.find((e) => e.id === "logical-BROWSER-Ana");
    expect(physicalEdge?.style?.strokeDasharray).toBe("4 4");
    expect(physicalEdge?.animated).toBe(false);
    expect(logicalEdge?.animated).toBe(false);
  });

  it("resalta enlaces solo cuando existe un evento real DATA/ACK correlacionado", () => {
    const serverEvents: NetworkEvent[] = [
      {
        id: "server-12",
        timestamp: "t+12.000s",
        category: "FRAME_FORWARDED",
        severity: "info",
        message: "Forwarded",
        source: "BROWSER-Ana",
        destination: "NATIVE-01",
        sequence: 12,
        details: {
          origin_session_id: "11111111-1111-4111-8111-111111111111",
          frame_type: "DATA",
          sequence_number: 7,
          vlan_id: 10,
          source_mac: "02:4E:46:10:00:01",
          destination_mac: "02:4E:46:20:00:02",
        },
      },
    ];
    const activity = extractLatestFrameActivity(serverEvents, agents);
    expect(activity).not.toBeNull();
    expect(activity?.sourceNodeId).toBe("BROWSER-Ana");
    expect(activity?.targetNodeIds).toEqual(["NATIVE-01"]);

    const graph = buildTopologyGraph({
      agents,
      pausedLinks: [],
      networkConditions: [],
      apName: "Lab AP",
      activeActivity: activity,
    });
    const edgeSrc = graph.edges.find((e) => e.id === "logical-BROWSER-Ana");
    const edgeDst = graph.edges.find((e) => e.id === "logical-NATIVE-01");
    expect(edgeSrc?.animated).toBe(true);
    expect(edgeDst?.animated).toBe(true);
    expect(edgeSrc?.source).toBe("BROWSER-Ana");
    expect(edgeSrc?.target).toBe("netforge-server");
    expect(edgeDst?.source).toBe("netforge-server");
    expect(edgeDst?.target).toBe("NATIVE-01");
    expect(String(edgeSrc?.label)).toContain("DATA seq 7");
  });

  function participants(count: number): Agent[] {
    return Array.from({ length: count }, (_, index) => {
      const suffix = String(index + 1).padStart(2, "0");
      return {
        id: `NODE-${suffix}`,
        hostname: `NODE-${suffix}`,
        ip: `192.168.1.${index + 10}`,
        mac: `02:4E:46:00:00:${suffix}`,
        vlan: [10, 20, 30][index % 3]!,
        status: "online" as const,
        heartbeat: `t+${index}.000s`,
        duration: "desde t+1.000s",
        sessionId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        clientType: index % 2 === 0 ? ("browser" as const) : ("native" as const),
      };
    });
  }

  function graphFor(list: Agent[]) {
    return buildTopologyGraph({
      agents: list,
      pausedLinks: [],
      networkConditions: [],
      apName: "Lab AP",
      activeActivity: null,
    });
  }

  function nodeRectangle(node: ReturnType<typeof graphFor>["nodes"][number]) {
    const width = Number(node.style?.width ?? 0);
    const height = Number(node.style?.height ?? 0);
    return {
      id: node.id,
      left: node.position.x,
      right: node.position.x + width,
      top: node.position.y,
      bottom: node.position.y + height,
    };
  }

  it.each([1, 2, 3, 4, 6, 10, 15, 20, 30, 40])(
    "distribuye %i participantes sin superponer tarjetas",
    (count) => {
      const graph = graphFor(participants(count));
      expect(graph.nodes).toHaveLength(count + 2);
      const rectangles = graph.nodes.map(nodeRectangle);
      for (let left = 0; left < rectangles.length; left += 1) {
        for (let right = left + 1; right < rectangles.length; right += 1) {
          const a = rectangles[left]!;
          const b = rectangles[right]!;
          const overlap =
            a.left < b.right &&
            a.right > b.left &&
            a.top < b.bottom &&
            a.bottom > b.top;
          expect(overlap, `${a.id} se superpone con ${b.id}`).toBe(false);
        }
      }
      if (count > 10) {
        const rings = new Set(
          graph.nodes
            .filter((node) => node.data.kind === "agent")
            .map((node) => node.data.ringIndex),
        );
        expect(rings.size).toBeGreaterThan(1);
      }
    },
  );

  it.each([1, 3, 4, 10, 20, 40])(
    "crea exactamente un enlace lógico servidor-agente para %i participantes",
    (count) => {
      const expectedAgents = new Set(
        participants(count).map((agent) => agent.id),
      );
      const graph = graphFor(participants(count));
      const logical = graph.edges.filter((edge) => edge.data?.["logical"]);
      expect(logical).toHaveLength(count);
      for (const edge of logical) {
        expect(
          edge.source === "netforge-server" || edge.target === "netforge-server",
        ).toBe(true);
        const agentId =
          edge.source === "netforge-server" ? edge.target : edge.source;
        expect(expectedAgents.has(agentId)).toBe(true);
        expect(
          expectedAgents.has(edge.source) && expectedAgents.has(edge.target),
        ).toBe(false);
      }
    },
  );

  it("enruta 40 enlaces sin atravesar tarjetas ajenas", () => {
    const graph = graphFor(participants(40));
    const rectangles = new Map(
      graph.nodes.map((node) => [node.id, nodeRectangle(node)]),
    );
    const centerOf = (nodeId: string) => {
      const rectangle = rectangles.get(nodeId)!;
      return {
        x: (rectangle.left + rectangle.right) / 2,
        y: (rectangle.top + rectangle.bottom) / 2,
      };
    };
    const logical = graph.edges.filter((edge) => edge.data?.["logical"]);
    for (const edge of logical) {
      const route = (edge.data?.["routePoints"] ?? []) as Array<{
        x: number;
        y: number;
      }>;
      const points = [centerOf(edge.source), ...route, centerOf(edge.target)];
      for (let segment = 1; segment < points.length; segment += 1) {
        const start = points[segment - 1]!;
        const end = points[segment]!;
        const samples = Math.max(
          2,
          Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 4),
        );
        for (let sample = 1; sample < samples; sample += 1) {
          const ratio = sample / samples;
          const point = {
            x: start.x + (end.x - start.x) * ratio,
            y: start.y + (end.y - start.y) * ratio,
          };
          for (const rectangle of rectangles.values()) {
            if (
              rectangle.id === edge.source ||
              rectangle.id === edge.target
            ) {
              continue;
            }
            const inside =
              point.x > rectangle.left &&
              point.x < rectangle.right &&
              point.y > rectangle.top &&
              point.y < rectangle.bottom;
            expect(
              inside,
              `${edge.id} atraviesa la tarjeta ${rectangle.id}`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it("mantiene posiciones deterministas ante métricas, eventos y orden de entrada", () => {
    const original = participants(20);
    const updated = [...original]
      .reverse()
      .map((agent, index) => ({
        ...agent,
        heartbeat: `t+${100 + index}.000s`,
        status: index === 0 ? ("offline" as const) : agent.status,
      }));
    const before = graphFor(original);
    const after = graphFor(updated);
    const positions = (graph: typeof before) =>
      Object.fromEntries(
        graph.nodes.map((node) => [node.id, node.position]),
      );
    expect(positions(after)).toEqual(positions(before));
  });

  it("incorpora y retira participantes sin enlaces residuales", () => {
    const initial = participants(4);
    const joined = graphFor(participants(5));
    expect(joined.nodes.some((node) => node.id === "NODE-05")).toBe(true);
    expect(joined.edges.some((edge) => edge.id === "logical-NODE-05")).toBe(true);

    const disconnected = graphFor(initial.slice(0, 3));
    expect(disconnected.nodes.some((node) => node.id === "NODE-04")).toBe(false);
    expect(
      disconnected.edges.some((edge) => edge.id === "logical-NODE-04"),
    ).toBe(false);
    expect(
      disconnected.edges.filter((edge) => edge.data?.["logical"]),
    ).toHaveLength(3);
  });

  it("conserva colores VLAN en tarjetas y enlaces lógicos", () => {
    const graph = graphFor(participants(3));
    for (const agent of participants(3)) {
      const node = graph.nodes.find((item) => item.id === agent.id);
      const edge = graph.edges.find((item) => item.id === `logical-${agent.id}`);
      expect(node?.data.agent?.vlan).toBe(agent.vlan);
      expect(edge?.style?.stroke).toBe(vlanColor(agent.vlan).stroke);
    }
  });
});

describe("Correlación de flujo de comunicación", () => {
  it("separa sesiones distintas con igual secuencia y marca 'No observado' sin mezclar relojes", () => {
    const snapshot = makeBaseSnapshot();
    const s1 = "11111111-1111-4111-8111-111111111111";
    const s2 = "33333333-3333-4333-8333-333333333333";
    const sDst = "22222222-2222-4222-8222-222222222222";
    snapshot.agents = [
      {
        id: "NODE-1",
        hostname: "NODE-1",
        ip: "10.0.0.1",
        mac: "02:4E:46:00:00:01",
        vlan: 10,
        status: "online",
        heartbeat: "t+5.0s",
        duration: "desde t+1.0s",
        sessionId: s1,
        clientType: "browser",
      },
      {
        id: "NODE-2",
        hostname: "NODE-2",
        ip: "10.0.0.2",
        mac: "02:4E:46:00:00:02",
        vlan: 10,
        status: "online",
        heartbeat: "t+5.0s",
        duration: "desde t+1.0s",
        sessionId: sDst,
        clientType: "native",
      },
    ];
    snapshot.distributedTransmissions = [
      {
        id: "tx-1",
        reportingSessionId: s1,
        reportingNodeId: "NODE-1",
        originSessionId: s1,
        sourceMac: "02:4E:46:00:00:01",
        destinationMac: "02:4E:46:00:00:02",
        sequence: 1,
        vlan: 10,
        frameType: "DATA",
        state: "DELIVERED",
        attempts: 2,
        retransmissions: 1,
        rttMs: 14.2,
        durationMs: 28.4,
        failureReason: null,
        telemetryStatus: "AVAILABLE",
      },
    ];
    // Eventos reales del Server (dispatcher.py + adapter.ts):
    // MAC_LEARNED solo reporta origin_session_id, node_id y vlan_id (sin seq/MAC destino).
    // FRAME_FORWARDED no incluye frame_type en ForwardingDecision.public().
    // Un evento con la misma secuencia 1 en otra sesión (s2) NO debe contaminar tx-1.
    snapshot.serverEvents = [
      {
        id: "server-1",
        timestamp: "t+10.000s",
        category: "MAC_LEARNED",
        severity: "info",
        message: "source MAC learned on logical port",
        source: "NODE-1",
        destination: "Network",
        sequence: 1,
        details: {
          origin_session_id: s1,
          vlan_id: 10,
        },
      },
      {
        id: "server-2",
        timestamp: "t+10.001s",
        category: "FRAME_RECEIVED",
        severity: "info",
        message: "valid NFP frame accepted by logical switch",
        source: "NODE-1",
        destination: "Network",
        sequence: 2,
        details: {
          origin_session_id: s1,
          ingress_port: s1,
          egress_ports: [sDst],
          source_mac: "02:4E:46:00:00:01",
          destination_mac: "02:4E:46:00:00:02",
          vlan_id: 10,
          sequence_number: 1,
          frame_type: "DATA",
        },
      },
      {
        id: "server-3",
        timestamp: "t+10.003s",
        category: "FRAME_FORWARDED",
        severity: "info",
        message: "known unicast frame forwarded",
        source: "Server",
        destination: "Network",
        sequence: 3,
        details: {
          origin_session_id: null,
          ingress_port: s1,
          egress_ports: [sDst],
          source_mac: "02:4E:46:00:00:01",
          destination_mac: "02:4E:46:00:00:02",
          vlan_id: 10,
          sequence_number: 1,
        },
      },
      {
        id: "server-other-mac",
        timestamp: "t+98.000s",
        category: "MAC_LEARNED",
        severity: "info",
        message: "source MAC learned on logical port",
        source: "OTHER",
        destination: "Network",
        sequence: 4,
        details: {
          origin_session_id: s2,
          vlan_id: 10,
        },
      },
      {
        id: "server-other",
        timestamp: "t+99.000s",
        category: "FRAME_REJECTED",
        severity: "error",
        message: "Rejected from another session",
        source: "OTHER",
        destination: "Network",
        sequence: 5,
        details: {
          origin_session_id: s2,
          source_mac: "02:4E:46:00:00:01",
          destination_mac: "02:4E:46:00:00:02",
          vlan_id: 10,
          sequence_number: 1,
          frame_type: "DATA",
          reason: "INVALID",
        },
      },
    ];

    const flows = buildCommunicationFlows(snapshot);
    const txFlow = flows.find((f) => f.transmissionId === "tx-1");
    expect(txFlow).toBeDefined();
    // MAC_LEARNED no tiene sequence_number ni destination_mac: debe ir en learningContext,
    // nunca afirmarse como etapa confirmada de una transmisión puntual.
    expect(txFlow?.steps.some((s) => s.stage === "MAC_LEARNED")).toBe(false);
    expect(txFlow?.learningContext).toHaveLength(1);
    expect(txFlow?.learningContext[0]?.category).toBe("MAC_LEARNED");
    expect(txFlow?.learningContext[0]?.sessionId).toBe(s1);
    expect(txFlow?.steps.some((s) => s.stage === "FRAME_FORWARDED")).toBe(
      true,
    );
    expect(txFlow?.steps.some((s) => s.source === "not_observed")).toBe(true);
    // Los eventos de sesión s2 NO deben mezclarse dentro de tx-1 ni su learningContext
    expect(
      txFlow?.steps.some((s) => s.timestampLabel.includes("t+99.000s")),
    ).toBe(false);
    expect(
      txFlow?.learningContext.some((c) =>
        c.timestampLabel.includes("t+98.000s"),
      ),
    ).toBe(false);
    // Todos los timestamps indican reloj local sin mezclar relojes
    expect(
      txFlow?.steps.every(
        (s) =>
          s.timestampLabel.includes("reloj local") ||
          s.source === "not_observed",
      ),
    ).toBe(true);
  });
});

describe("Inspector visual proporcional de tramas NFP", () => {
  it("verifica vector independiente CRC32 IEEE 802.3 y decodifica DATA válida", () => {
    const checkInput = new TextEncoder().encode("123456789");
    expect(crc32(checkInput).toString(16).toUpperCase()).toBe("CBF43926");

    const rawData = encodeFrame({
      frameType: FrameType.DATA,
      destinationMac: macToBytes("02:4E:46:00:00:02"),
      sourceMac: macToBytes("02:4E:46:00:00:01"),
      vlanId: 10,
      sequenceNumber: 42,
      payload: new TextEncoder().encode("Hola"),
    });
    const expectedCrc = crc32(rawData.subarray(0, rawData.length - 4));
    const expectedCrcHex = `0x${expectedCrc.toString(16).padStart(8, "0").toUpperCase()}`;

    const dataView: AgentFrameView = {
      id: "f-data",
      timestamp: "t+5.000s",
      monotonicTime: 5,
      direction: "sent",
      frameType: "DATA",
      sourceMac: "02:4E:46:00:00:01",
      destinationMac: "02:4E:46:00:00:02",
      vlan: 10,
      sequence: 42,
      payloadLength: 4,
      crc32: expectedCrcHex,
      status: "SENT_TO_SERVER",
      hexadecimal: bytesToHex(rawData),
      originSessionId: null,
      acknowledgedFrameType: null,
    };

    const parsed = parseNfpFrameLayout(dataView);
    expect(parsed.totalBytes).toBe(24 + 4 + 4);
    expect(parsed.headerBytes).toBe(24);
    expect(parsed.payloadBytes).toBe(4);
    expect(parsed.crcBytes).toBe(4);
    expect(parsed.isTruncated).toBe(false);
    expect(parsed.envelopePresent).toBe(false);
    expect(parsed.envelopeBytes).toBe(0);
    expect(parsed.segments.map((s) => s.key)).toEqual([
      "MAGIC",
      "VERSION",
      "TYPE",
      "DST",
      "SRC",
      "VLAN",
      "SEQ",
      "LENGTH",
      "PAYLOAD",
      "CRC32",
    ]);
    expect(parsed.crcMatchesWire).toBe(true);
    expect(parsed.wireCrcHex).toBe(expectedCrcHex);
    expect(parsed.computedCrcHex).toBe(expectedCrcHex);
  });

  it("decodifica ACK válida (52 bytes sin envelope) y excluye envelope NE de 19 bytes del CRC32", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const ackPayload = encodeAckPayload({
      sessionId,
      acknowledgedSequenceNumber: 42,
      acknowledgedFrameType: FrameType.DATA,
    });
    expect(ackPayload.length).toBe(24);

    const rawAck = encodeFrame({
      frameType: FrameType.ACK,
      destinationMac: macToBytes("02:4E:46:00:00:01"),
      sourceMac: macToBytes("02:4E:46:00:00:02"),
      vlanId: 10,
      sequenceNumber: 1,
      payload: ackPayload,
    });
    expect(rawAck.length).toBe(52);

    const parsedAck = inspectNfpWireBytes(rawAck, { direction: "sent" });
    expect(parsedAck.totalBytes).toBe(52);
    expect(parsedAck.payloadBytes).toBe(24);
    expect(parsedAck.crcMatchesWire).toBe(true);
    expect(parsedAck.ackSummary?.acknowledgedSequence).toBe(42);
    expect(parsedAck.ackSummary?.acknowledgedFrameType).toBe("DATA (0x01)");

    const envelopeBytes = encodeForwardingEnvelope({
      originSessionId: sessionId,
      frameBytes: rawAck,
    });
    expect(envelopeBytes.length).toBe(19 + 52);

    const parsedEnvelope = inspectNfpWireBytes(envelopeBytes);
    expect(parsedEnvelope.envelopePresent).toBe(true);
    expect(parsedEnvelope.envelopeInWire).toBe(true);
    expect(parsedEnvelope.envelopeBytes).toBe(19);
    expect(parsedEnvelope.envelopeOriginSessionId).toBe(sessionId);
    expect(parsedEnvelope.totalBytes).toBe(52);
    expect(parsedEnvelope.crcMatchesWire).toBe(true);
    expect(parsedEnvelope.computedCrcHex).toBe(parsedAck.computedCrcHex);
  });

  it("detecta CRC inválido, tramas truncadas y respeta byteOffset distinto de cero", () => {
    const rawData = encodeFrame({
      frameType: FrameType.DATA,
      destinationMac: macToBytes("02:4E:46:00:00:02"),
      sourceMac: macToBytes("02:4E:46:00:00:01"),
      vlanId: 10,
      sequenceNumber: 7,
      payload: new TextEncoder().encode("Prueba"),
    });

    // Subarray con byteOffset distinto de cero
    const padded = new Uint8Array(7 + rawData.length + 5);
    padded.fill(0xaa);
    padded.set(rawData, 7);
    const offsetSlice = padded.subarray(7, 7 + rawData.length);
    expect(offsetSlice.byteOffset).toBe(7);

    const parsedOffset = inspectNfpWireBytes(offsetSlice);
    expect(parsedOffset.isTruncated).toBe(false);
    expect(parsedOffset.totalBytes).toBe(rawData.length);
    expect(parsedOffset.crcMatchesWire).toBe(true);

    // CRC inválido por corrupción de bit en el payload sin recalcular CRC
    const corrupted = new Uint8Array(rawData);
    corrupted[24] = (corrupted[24] ?? 0) ^ 0x01;
    const parsedCorrupted = inspectNfpWireBytes(corrupted);
    expect(parsedCorrupted.isTruncated).toBe(false);
    expect(parsedCorrupted.crcMatchesWire).toBe(false);
    expect(parsedCorrupted.wireCrcHex).not.toBe(parsedCorrupted.computedCrcHex);

    // Trama truncada (< cabecera 24 B y payload incompleto)
    const truncatedHeader = inspectNfpWireBytes(rawData.subarray(0, 20));
    expect(truncatedHeader.isTruncated).toBe(true);
    expect(truncatedHeader.crcMatchesWire).toBeNull();
    expect(truncatedHeader.wireCrcHex).toBeNull();

    const truncatedPayload = inspectNfpWireBytes(
      rawData.subarray(0, rawData.length - 3),
    );
    expect(truncatedPayload.isTruncated).toBe(true);
    expect(truncatedPayload.crcMatchesWire).toBeNull();
  });
});
