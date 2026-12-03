import { useState } from "react";
import { ArrowRight, CheckCircle2, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Details,
  Drawer,
  Progress,
  Section,
  command,
  valueWithUnit,
} from "@/components/shared/ui";
import {
  translateClientType,
  translateForwardingDecision,
  translateNodeStatus,
  translateTransferStatus,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";
import type { Agent, FileTransfer, NetworkFrame } from "@/types/network";

export function AgentDetails({
  agent,
  onClose,
}: {
  agent: Agent;
  onClose: () => void;
}) {
  const data = useNetwork();
  const current = data.agents.find((a) => a.id === agent.id) ?? agent;
  const telemetry =
    data.distributedTelemetry.find(
      (item) =>
        (current.sessionId && item.sessionId === current.sessionId) ||
        item.nodeId === current.id,
    ) ?? null;

  return (
    <Drawer title={`Nodo ${current.id}`} onClose={onClose}>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Monitor className="text-primary" />
        <Badge tone={current.status === "online" ? "success" : "muted"}>
          {translateNodeStatus(current.status)}
        </Badge>
        <Badge tone="cyan">{translateClientType(current.clientType)}</Badge>
      </div>
      <Details
        items={{
          "Nombre de host": current.hostname,
          "Tipo de cliente": translateClientType(current.clientType),
          "IP observada": current.ip,
          "MAC virtual": current.mac,
          "VLAN lógica": `VLAN ${current.vlan}`,
          Sesión: current.sessionId ?? "No disponible",
          "Último latido": current.heartbeat,
          Conectado: current.duration,
          "RTT promedio (telemetría)": valueWithUnit(
            typeof telemetry?.metrics?.["average_rtt_ms"] === "number"
              ? telemetry.metrics["average_rtt_ms"]
              : null,
            "ms",
          ),
          "Entregas confirmadas":
            telemetry?.metrics?.["delivered_transmissions"] ?? "No reportado",
          Retransmisiones:
            telemetry?.metrics?.["retransmissions"] ?? "No reportado",
          "Errores CRC":
            telemetry?.metrics?.["crc_errors"] ?? "No reportado",
        }}
      />
      <label className="field-label">
        Cambiar VLAN lógica
        <select
          aria-label="Cambiar VLAN del agente"
          value={current.vlan}
          onChange={(e) =>
            void command({
              type: "change-vlan",
              agentId: current.id,
              vlan: Number(e.target.value),
            })
          }
        >
          {data.vlans.map((v) => (
            <option key={v.id} value={v.id}>
              VLAN {v.id} — {v.name}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-5 text-xs text-muted-foreground">
        Asignación lógica de NetForge en el switch virtual. No modifica la
        configuración física Wi‑Fi/Ethernet del dispositivo.
      </p>
    </Drawer>
  );
}

const fields = [
  "SRC",
  "DST",
  "VLAN",
  "SEQ",
  "TYPE",
  "LENGTH",
  "PAYLOAD",
  "CRC32",
] as const;

export function FrameContent({ frame }: { frame: NetworkFrame }) {
  const [field, setField] = useState<(typeof fields)[number]>("SRC");
  const [tab, setTab] = useState<"decoded" | "hex" | "payload">("decoded");
  const values = {
    SRC: frame.sourceMac,
    DST: frame.destinationMac,
    VLAN: frame.vlan,
    SEQ: frame.sequence,
    TYPE: frame.type,
    LENGTH: `${frame.length} bytes`,
    PAYLOAD: frame.payload,
    CRC32: frame.receivedCrc,
  };
  const descriptions = {
    SRC: "Dirección MAC virtual de origen",
    DST: "Dirección MAC virtual de destino",
    VLAN: "Identificador de VLAN lógica en NetForge",
    SEQ: "Número de secuencia asignado por el motor ARQ",
    TYPE: "Clasificación de la trama NFP (DATA / ACK / FILE)",
    LENGTH: "Longitud del payload reportada por el motor",
    PAYLOAD: "Contenido de aplicación",
    CRC32: "CRC32 recibido reportado por el motor",
  };
  return (
    <>
      <div className="mt-5 flex items-center gap-3">
        <Badge tone={frame.crc === "Valid" ? "success" : "error"}>
          CRC {frame.crc === "Valid" ? "Válido" : "Error"}
        </Badge>
        <Badge tone={frame.delivery === "Delivered" ? "success" : "warning"}>
          {translateTransmissionState(frame.delivery)}
        </Badge>
      </div>
      <div className="segment-strip">
        {fields.map((f) => (
          <Button
            variant="ghost"
            key={f}
            className={field === f ? "selected" : ""}
            onClick={() => setField(f)}
          >
            {f}
          </Button>
        ))}
      </div>
      <div className="mb-5 rounded-md border border-border p-3">
        <div className="text-xs text-muted-foreground">
          {descriptions[field]}
        </div>
        <div className="mono mt-2 break-all text-primary">{values[field]}</div>
      </div>
      <div className="mb-4 flex gap-2">
        {(["decoded", "hex", "payload"] as const).map((t) => (
          <Button
            key={t}
            size="sm"
            variant={tab === t ? "secondary" : "ghost"}
            onClick={() => setTab(t)}
          >
            {t === "hex"
              ? "Hex / ASCII"
              : t === "decoded"
                ? "Campos decodificados"
                : "Payload"}
          </Button>
        ))}
      </div>
      {tab === "decoded" ? (
        <Details
          items={{
            "ID de trama": frame.id,
            Origen: frame.source,
            Destino: frame.destination,
            VLAN: frame.vlan,
            Secuencia: frame.sequence,
            "Tipo de trama": frame.type,
            "Longitud payload": `${frame.length} bytes`,
            "CRC esperado": frame.expectedCrc,
            "CRC recibido": frame.receivedCrc,
            "Decisión de conmutación": translateForwardingDecision(
              frame.decision,
            ),
            Reintentos: frame.retry,
            "Estado ACK":
              frame.delivery === "Delivered" ? "Confirmado" : "Pendiente",
          }}
        />
      ) : tab === "hex" ? (
        <>
          <p className="mb-3 text-xs text-muted-foreground">
            Bytes de ejemplo del payload (esta vista resumida no muestra el
            encabezado binario NFP completo).
          </p>
          <div className="hex-view">
            {Array.from(new TextEncoder().encode(frame.payload))
              .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
              .join(" ")}
          </div>
          <div className="hex-view mt-3 text-foreground">{frame.payload}</div>
        </>
      ) : (
        <div className="hex-view text-foreground">{frame.payload}</div>
      )}
      <Section title="Línea de tiempo de transmisión">
        <div className="event-row">
          <Badge tone="cyan">FRAME_SENT</Badge>
          <span className="mono">
            {frame.timestamp} · SEQ {frame.sequence}
          </span>
        </div>
        {frame.retry > 0 && (
          <div className="event-row">
            <Badge tone="warning">RETRANSMISSION</Badge>
            <span className="mono">Reintento {frame.retry}</span>
          </div>
        )}
        <div className="event-row">
          <Badge tone={frame.crc === "Valid" ? "success" : "error"}>
            {frame.crc === "Valid" ? "CRC_OK" : "CRC_ERROR"}
          </Badge>
          <ArrowRight size={13} />
          <span>{translateTransmissionState(frame.delivery)}</span>
        </div>
      </Section>
    </>
  );
}

export function FrameDetails({
  frame,
  onClose,
}: {
  frame: NetworkFrame;
  onClose: () => void;
}) {
  return (
    <Drawer title={`Trama ${frame.id}`} onClose={onClose}>
      <FrameContent frame={frame} />
    </Drawer>
  );
}

export function TransferDetails({
  transfer,
  onClose,
}: {
  transfer: FileTransfer;
  onClose: () => void;
}) {
  return (
    <Drawer title={transfer.name} onClose={onClose}>
      <div className="mt-6">
        <Progress value={transfer.progress} />
      </div>
      <Details
        items={{
          "ID de transferencia": transfer.id,
          Origen: transfer.source,
          Destino: transfer.destination,
          Tamaño: transfer.size,
          Duración: transfer.duration,
          Throughput: transfer.throughput,
          "Tramas enviadas": transfer.frames,
          "Fragmentos confirmados": `${transfer.acknowledged} / ${transfer.chunks}`,
          Retransmisiones: transfer.retransmissions,
          "Errores CRC": transfer.crcErrors,
          "Tiempo restante": "No disponible",
        }}
      />
      <div className="flex items-center gap-2">
        <CheckCircle2 size={15} className="text-primary" />
        <Badge tone={transfer.status === "Completed" ? "success" : "cyan"}>
          {translateTransferStatus(transfer.rawStatus ?? transfer.status)}
        </Badge>
      </div>
      <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
        Metadatos de transferencia reportados por el agente. Por privacidad, el
        contenido de los archivos no se replica en la telemetría del servidor.
      </p>
    </Drawer>
  );
}
