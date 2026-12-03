import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Activity,
  Cable,
  Download,
  FileUp,
  Layers,
  MessageSquare,
  Send,
  ScanLine,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Details,
  Empty,
  Notice,
  PageHeading,
  Progress,
  Section,
  valueWithUnit,
} from "@/components/shared/ui";
import { NetworkChart } from "@/components/charts/network-chart";
import { PersistenceHealth } from "@/components/workspace/persistence-health";
import { AgentUnavailableNotice } from "@/features/workspace/screens";
import { ApiError } from "@/lib/api/errors";
import {
  translateBackendError,
  translateConnectionState,
  translateDirection,
  translateFrameStatus,
  translateNodeStatus,
  translateTransferStatus,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { parseNfpFrameLayout, type NfpFieldKey } from "@/lib/nfp/frame-layout";
import { agentActions } from "@/services/agent-actions";
import { useNetwork } from "@/services/network";
import { observabilityApi } from "@/services/observability";
import type { AgentPeer } from "@/types/network";

function errorMessage(error: unknown) {
  return error instanceof Error
    ? translateBackendError(error.message)
    : "Error inesperado al ejecutar la operación.";
}

function peerLabel(peer: AgentPeer, localVlan: number | null) {
  const problem =
    peer.status === "offline"
      ? translateNodeStatus("offline")
      : localVlan !== null && peer.vlan !== localVlan
        ? `VLAN ${peer.vlan} incompatible`
        : null;
  return `${peer.nodeId} · ${peer.mac}${problem ? ` · ${problem}` : ""}`;
}

function usablePeer(peer: AgentPeer, localVlan: number | null) {
  return (
    peer.status === "online" && (localVlan === null || peer.vlan === localVlan)
  );
}

function useAgentHistory(category: "transmissions" | "transfers") {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void observabilityApi
      .agentHistory(
        category,
        new URLSearchParams({ limit: "25", offset: String(offset) }),
        controller.signal,
      )
      .then((page) => {
        setItems(page.items);
        setHasMore(page.has_more);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setItems([]);
          setError(errorMessage(reason));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [category, offset, revision]);
  return {
    items,
    setItems,
    offset,
    setOffset,
    hasMore,
    loading,
    error,
    refresh: () => setRevision((value) => value + 1),
  };
}

export function ConnectionScreen() {
  const data = useNetwork();
  const [serverUrl, setServerUrl] = useState(
    data.agentIdentity?.serverUrl || data.settings.address,
  );
  const [busy, setBusy] = useState(false);
  const operate = async (kind: "connect" | "disconnect") => {
    setBusy(true);
    try {
      if (kind === "connect") await agentActions.connect(serverUrl.trim());
      else await agentActions.disconnect();
      toast.success(
        kind === "connect" ? "Agente conectado." : "Agente desconectado.",
      );
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Configuración de conexión"
        description="Controla la sesión WebSocket NFP real del Native Agent local en Python."
      />
      {data.connectivity.agentError && (
        <AgentUnavailableNotice error={data.connectivity.agentError} />
      )}
      <div className="overview-grid">
        <Section title="Controles de conexión" icon={<Cable />}>
          <form
            className="form-section"
            onSubmit={(event) => {
              event.preventDefault();
              void operate("connect");
            }}
          >
            <label className="field-label">
              URL WebSocket NFP del Servidor
              <input
                data-testid="agent-server-url"
                required
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="ws://127.0.0.1:8000/ws"
              />
            </label>
            <div className="mt-5 flex gap-2">
              <Button data-testid="agent-connect" disabled={busy} type="submit">
                Conectar
              </Button>
              <Button
                data-testid="agent-disconnect"
                disabled={busy || data.connection === "disconnected"}
                type="button"
                variant="outline"
                onClick={() => void operate("disconnect")}
              >
                Desconectar
              </Button>
            </div>
          </form>
        </Section>
        <Section title="Estado observado" icon={<Activity />}>
          <div
            className="p-5"
            data-testid="agent-live-identity"
            data-nfp-state={data.connection}
            data-api-state={data.connectivity.agentApi}
          >
            <div className="flex flex-wrap gap-2">
              <Badge
                tone={
                  data.connectivity.agentApi === "connected"
                    ? "success"
                    : "error"
                }
              >
                API {translateConnectionState(data.connectivity.agentApi)}
              </Badge>
              <Badge
                tone={data.connection === "connected" ? "success" : "warning"}
              >
                NFP {translateConnectionState(data.connection)}
              </Badge>
              <Badge
                tone={
                  data.connectivity.agentEvents === "connected"
                    ? "success"
                    : "warning"
                }
              >
                Eventos {translateConnectionState(data.connectivity.agentEvents)}
              </Badge>
            </div>
            <dl className="detail-list">
              <div>
                <dt>Node ID</dt>
                <dd>{data.agentIdentity?.nodeId ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>MAC virtual</dt>
                <dd>{data.agentIdentity?.virtualMac ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>UUID de sesión</dt>
                <dd>{data.session}</dd>
              </div>
              <div>
                <dt>VLAN (gestionada por Server)</dt>
                <dd>{data.agentIdentity?.vlanId ?? "No disponible"}</dd>
              </div>
              <div>
                <dt>API REST del agente</dt>
                <dd>{data.settings.apiUrl}</dd>
              </div>
              <div>
                <dt>Eventos locales</dt>
                <dd>{data.settings.wsUrl}</dd>
              </div>
            </dl>
          </div>
        </Section>
      </div>
    </>
  );
}

export function MessagesScreen() {
  const data = useNetwork();
  const history = useAgentHistory("transmissions");
  const [destination, setDestination] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const bytes = new TextEncoder().encode(content).length;
  const localVlan = data.agentIdentity?.vlanId ?? null;
  const selected = data.agentPeers.find((peer) => peer.mac === destination);
  const valid = Boolean(
    selected &&
    usablePeer(selected, localVlan) &&
    content.trim() &&
    bytes <= 1500,
  );
  const send = async () => {
    setBusy(true);
    setOperationError(null);
    try {
      await agentActions.sendMessage(destination, content);
      setContent("");
      toast.success(
        "Mensaje admitido por el motor ARQ; la entrega final depende del ACK.",
      );
    } catch (error) {
      const message = errorMessage(error);
      setOperationError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Mensajes NFP"
        description="Mensajes DATA confiables bajo control Stop-and-Wait ARQ reportados por el agente local."
      />
      {operationError && <Notice>{operationError}</Notice>}
      <Section title="Conversación confiable (DATA / ACK)" icon={<MessageSquare />}>
        <div className="messages-layout">
          <div className="messages-peers">
            <label className="field-label">
              Destinatario
              <select
                data-testid="message-destination"
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">Selecciona un par</option>
                {data.agentPeers.map((peer) => (
                  <option
                    key={peer.sessionId}
                    value={peer.mac}
                    disabled={!usablePeer(peer, localVlan)}
                  >
                    {peerLabel(peer, localVlan)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="messages-main">
            <div className="message-history" data-testid="message-history">
              {data.agentMessages.map((message) => (
                <article
                  key={message.id}
                  className={`message ${message.direction === "outgoing" ? "outgoing" : ""}`}
                >
                  <div className="message-party">
                    {message.direction === "outgoing"
                      ? `Para ${message.destinationMac}`
                      : `De ${message.sourceMac}`}
                  </div>
                  <p>{message.content ?? "Payload binario/no textual DATA"}</p>
                  <div className="message-meta">
                    <span>seq {message.sequence}</span>
                    <span>
                      {translateTransmissionState(message.state)} (
                      {message.state.toUpperCase()})
                    </span>
                    <span>intentos {message.attempts}</span>
                    <span>reintentos {message.retransmissions}</span>
                    {message.rttMs !== null && (
                      <span>RTT {message.rttMs.toFixed(2)} ms</span>
                    )}
                    {message.failureReason && (
                      <span>{message.failureReason}</span>
                    )}
                    <time>t+{message.monotonicTime.toFixed(3)}s</time>
                  </div>
                </article>
              ))}
              {!data.agentMessages.length && (
                <Empty>
                  {data.agentPeers.length
                    ? "Selecciona un destinatario y escribe el primer mensaje. El detalle DATA/ACK aparecerá debajo de cada burbuja."
                    : "No hay destinatarios disponibles. Conecta otro agente en la misma VLAN para iniciar una conversación."}
                </Empty>
              )}
            </div>
            <div className="message-compose">
              <textarea
                data-testid="message-content"
                aria-label="Contenido del mensaje"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                placeholder="Mensaje DATA (máximo 1500 bytes UTF-8)"
                rows={2}
              />
              <span
                className={
                  bytes > 1500 ? "text-destructive" : "text-muted-foreground"
                }
              >
                {bytes}/1500 B
              </span>
              <Button
                data-testid="message-send"
                disabled={busy || !valid}
                onClick={() => void send()}
              >
                <Send />
                Enviar
              </Button>
            </div>
          </div>
        </div>
      </Section>
      <Section
        title="Historial persistente de transmisiones (SQLite)"
        icon={<MessageSquare />}
        action={
          <Button variant="outline" onClick={history.refresh}>
            Actualizar
          </Button>
        }
      >
        {history.error && <Notice>{history.error}</Notice>}
        {history.loading ? (
          <Empty>Cargando transmisiones persistentes…</Empty>
        ) : history.items.length ? (
          <div className="table-scroll">
            <table
              className="data-table"
              data-testid="agent-transmission-history"
            >
              <thead>
                <tr>
                  <th>Completado</th>
                  <th>Transmisión</th>
                  <th>Sesión</th>
                  <th>Flujo</th>
                  <th>Estado</th>
                  <th>Intentos</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => {
                  const rawState = String(item["state"]);
                  return (
                    <tr key={String(item["transmission_id"])}>
                      <td>
                        {String(item["completed_at"] ?? "No disponible")}
                      </td>
                      <td className="mono">{String(item["transmission_id"])}</td>
                      <td className="mono">
                        {String(item["origin_session_id"])}
                      </td>
                      <td>
                        {String(item["source_mac"])} →{" "}
                        {String(item["destination_mac"])} ·{" "}
                        {String(item["frame_type"])}
                      </td>
                      <td>
                        {translateTransmissionState(rawState)} ({rawState})
                      </td>
                      <td>
                        {String(item["attempt_count"])} (
                        {String(item["retry_count"])} reintentos)
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          !history.error && (
            <Empty>No hay transmisiones terminales persistidas.</Empty>
          )
        )}
        <div className="toolbar justify-end px-4 py-3">
          <span className="section-note">
            Las sesiones anteriores son históricas y nunca representan trabajo
            pendiente.
          </span>
          <Button
            variant="outline"
            disabled={history.offset === 0 || history.loading}
            onClick={() => history.setOffset(Math.max(0, history.offset - 25))}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            disabled={!history.hasMore || history.loading}
            onClick={() => history.setOffset(history.offset + 25)}
          >
            Siguiente
          </Button>
        </div>
      </Section>
    </>
  );
}

export function TransfersScreen() {
  const data = useNetwork();
  const history = useAgentHistory("transfers");
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const localVlan = data.agentIdentity?.vlanId ?? null;
  const selected = data.agentPeers.find((peer) => peer.mac === destination);
  const acceptDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setFile(event.dataTransfer.files.item(0));
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await agentActions.upload(file, destination);
      toast.success(
        "Archivo cargado; la transferencia NFP continúa de forma asíncrona.",
      );
      setFile(null);
      if (input.current) input.current.value = "";
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Transferencia de archivos (Native Agent)"
        description="Carga multipart local y progreso verificado por fragmentos NFP en el servicio Python."
      />
      <Section title="Enviar un archivo" icon={<FileUp />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Destinatario
              <select
                data-testid="transfer-destination"
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">Selecciona un par</option>
                {data.agentPeers.map((peer) => (
                  <option
                    key={peer.sessionId}
                    value={peer.mac}
                    disabled={!usablePeer(peer, localVlan)}
                  >
                    {peerLabel(peer, localVlan)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Archivo (sujeto al límite del backend)
              <input
                ref={input}
                data-testid="transfer-file"
                type="file"
                onChange={(event) =>
                  setFile(event.target.files?.item(0) ?? null)
                }
              />
            </label>
          </div>
          <div
            className="dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={acceptDrop}
            onClick={() => input.current?.click()}
          >
            <FileUp />
            <p>{file?.name ?? "Elige o arrastra un archivo local"}</p>
            <span>
              {file
                ? `${file.size.toLocaleString("es-EC")} bytes`
                : "La carga HTTP local es independiente del completado real por NFP."}
            </span>
          </div>
          <Button
            data-testid="transfer-upload"
            disabled={
              busy || !file || !selected || !usablePeer(selected, localVlan)
            }
            onClick={() => void upload()}
          >
            Subir y transferir por NFP
          </Button>
        </div>
      </Section>
      <Section
        title="Historial persistente de transferencias"
        icon={<Activity />}
        action={
          <Button variant="outline" onClick={history.refresh}>
            Actualizar
          </Button>
        }
      >
        {history.error && <Notice>{history.error}</Notice>}
        {downloadError && <Notice>{downloadError}</Notice>}
        {history.loading ? (
          <Empty>Cargando transferencias persistentes…</Empty>
        ) : history.items.length ? (
          <div className="table-scroll">
            <table
              className="data-table"
              data-testid="agent-persistent-transfer-history"
            >
              <thead>
                <tr>
                  <th>Actualizado</th>
                  <th>Archivo / UUID</th>
                  <th>Dirección / Estado</th>
                  <th>Progreso</th>
                  <th>Rendimiento</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => {
                  const id = String(item["transfer_id"]);
                  const name = String(item["filename"] ?? id);
                  const dir = String(item["direction"]);
                  const rawStatus = String(item["status"]);
                  const eligible =
                    item["download_eligible"] === true &&
                    dir === "incoming" &&
                    rawStatus === "COMPLETED";
                  return (
                    <tr key={id}>
                      <td>
                        {String(
                          item["updated_at"] ??
                            item["completed_at"] ??
                            "No disponible",
                        )}
                      </td>
                      <td>
                        {name}
                        <small className="block mono">{id}</small>
                      </td>
                      <td>
                        {translateDirection(dir)} ·{" "}
                        {translateTransferStatus(rawStatus)} ({rawStatus})
                      </td>
                      <td>
                        {Number(
                          item["confirmed_bytes"] ?? 0,
                        ).toLocaleString("es-EC")}{" "}
                        /{" "}
                        {Number(
                          item["total_bytes"] ?? 0,
                        ).toLocaleString("es-EC")}{" "}
                        B
                        <small className="block">
                          {String(item["completed_chunks"])} /{" "}
                          {String(item["total_chunks"])} fragmentos
                        </small>
                      </td>
                      <td>
                        {item["goodput_bytes_per_second"] == null
                          ? "No disponible"
                          : `${Number(item["goodput_bytes_per_second"]).toFixed(1)} B/s`}
                        <small className="block">
                          NFP{" "}
                          {item["nfp_bytes_per_second"] == null
                            ? "No disponible"
                            : `${Number(item["nfp_bytes_per_second"]).toFixed(1)} B/s`}
                        </small>
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`persistent-download-${id}`}
                          disabled={!eligible}
                          onClick={() => {
                            setDownloadError(null);
                            void agentActions
                              .download(id, name)
                              .catch((reason: unknown) => {
                                if (
                                  reason instanceof ApiError &&
                                  reason.status === 404
                                )
                                  history.setItems((current) =>
                                    current.map((record) =>
                                      record["transfer_id"] === id
                                        ? {
                                            ...record,
                                            download_eligible: false,
                                          }
                                        : record,
                                    ),
                                  );
                                const message = errorMessage(reason);
                                setDownloadError(message);
                                toast.error(message);
                              });
                          }}
                        >
                          <Download />
                          Descargar
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          !history.error && (
            <Empty>No hay transferencias persistidas en SQLite.</Empty>
          )
        )}
        <div className="toolbar justify-end px-4 py-3">
          <Button
            variant="outline"
            disabled={history.offset === 0 || history.loading}
            onClick={() => history.setOffset(Math.max(0, history.offset - 25))}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            disabled={!history.hasMore || history.loading}
            onClick={() => history.setOffset(history.offset + 25)}
          >
            Siguiente
          </Button>
        </div>
      </Section>
      <Section title="Transferencias de la sesión activa" icon={<Activity />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="transfer-history">
            <thead>
              <tr>
                <th>Archivo</th>
                <th>Dirección / Estado</th>
                <th>Progreso</th>
                <th>Fragmentos</th>
                <th>Rendimiento</th>
                <th>Acción</th>
              </tr>
            </thead>
            <tbody>
              {data.transfers.map((transfer) => (
                <tr key={transfer.id}>
                  <td>
                    {transfer.name}
                    <small className="block text-muted-foreground">
                      {transfer.totalBytes.toLocaleString("es-EC")} B
                    </small>
                  </td>
                  <td>
                    {translateDirection(transfer.direction)} ·{" "}
                    {translateTransferStatus(
                      transfer.rawStatus ?? transfer.status,
                    )}{" "}
                    ({transfer.rawStatus ?? transfer.status})
                    {transfer.failureReason && (
                      <small className="block text-destructive">
                        {transfer.failureReason}
                      </small>
                    )}
                  </td>
                  <td>
                    <Progress value={transfer.progress} />
                    <small>
                      {transfer.confirmedBytes.toLocaleString("es-EC")} /{" "}
                      {transfer.totalBytes.toLocaleString("es-EC")} B
                    </small>
                  </td>
                  <td>
                    {transfer.completedChunks}/{transfer.totalChunks}
                    <small className="block">
                      reintentos {transfer.retransmissions}
                    </small>
                  </td>
                  <td>
                    {valueWithUnit(transfer.goodputBytesPerSecond, "B/s")}
                    <small className="block">
                      NFP {valueWithUnit(transfer.nfpBytesPerSecond, "B/s")}
                    </small>
                  </td>
                  <td>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid={`download-${transfer.id}`}
                      disabled={
                        !transfer.downloadAvailable ||
                        transfer.direction !== "incoming" ||
                        transfer.rawStatus !== "COMPLETED"
                      }
                      onClick={() =>
                        void agentActions
                          .download(transfer.id, transfer.name)
                          .catch((error) => toast.error(errorMessage(error)))
                      }
                    >
                      <Download />
                      Descargar
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.transfers.length && (
            <Empty>No hay transferencias registradas en esta sesión.</Empty>
          )}
        </div>
      </Section>
    </>
  );
}

export function FramesScreen() {
  const data = useNetwork();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<NfpFieldKey>("MAGIC");
  const selected =
    data.agentFrames.find((frame) => frame.id === selectedId) ??
    data.agentFrames[0];
  const parsed = useMemo(
    () => (selected ? parseNfpFrameLayout(selected) : null),
    [selected],
  );
  const activeSegment = useMemo(() => {
    if (!parsed) return null;
    return (
      parsed.segments.find((segment) => segment.key === selectedField) ??
      parsed.segments[0] ??
      null
    );
  }, [parsed, selectedField]);

  return (
    <>
      <PageHeading
        title="Inspector visual de tramas NFP"
        description="Representación proporcional de los 10 campos binarios de NetForge Frame Protocol (NFP), offsets reales y diferenciación frente al envelope NE."
      />
      {data.agentEvents.some((event) => event.category === "CRC_ERROR") && (
        <Notice>
          CRC_ERROR observado: una trama corrupta fue rechazada al validar CRC32
          antes de ingresar al historial decodificado.
        </Notice>
      )}
      <Section title="Tramas reales capturadas por el agente" icon={<ScanLine />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="agent-frame-table">
            <thead>
              <tr>
                <th>Hora</th>
                <th>Dirección</th>
                <th>Tipo</th>
                <th>Flujo MAC</th>
                <th>VLAN / Secuencia</th>
                <th>Payload / CRC32</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {data.agentFrames.map((frame) => (
                <tr
                  className={`selectable ${selected?.id === frame.id ? "bg-secondary/40" : ""}`}
                  key={frame.id}
                  onClick={() => setSelectedId(frame.id)}
                >
                  <td className="mono">{frame.timestamp}</td>
                  <td>{translateDirection(frame.direction)}</td>
                  <td>
                    {frame.frameType}
                    {frame.acknowledgedFrameType && (
                      <small className="block text-muted-foreground">
                        confirma {frame.acknowledgedFrameType}
                      </small>
                    )}
                  </td>
                  <td className="mono">
                    {frame.sourceMac} → {frame.destinationMac}
                  </td>
                  <td className="mono">
                    VLAN {frame.vlan} / seq {frame.sequence}
                  </td>
                  <td className="mono">
                    {frame.payloadLength} B / {frame.crc32}
                  </td>
                  <td>{translateFrameStatus(frame.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.agentFrames.length && (
            <Empty>No hay tramas NFP decodificadas registradas aún.</Empty>
          )}
        </div>
      </Section>

      {selected && parsed && (
        <Section
          title={`Estructura binaria NFP · secuencia ${selected.sequence} (${parsed.totalBytes} bytes)`}
          icon={<Layers />}
        >
          <div className="p-4">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background/60 p-3 text-xs">
              <div>
                {parsed.envelopePresent ? (
                  <>
                    <Badge tone="violet">Envelope NE presente al ingreso (19 B)</Badge>
                    <p className="mt-1 text-muted-foreground">
                      El servidor antepuso 19 bytes del{" "}
                      <strong>envelope NE</strong> (2 B Magic{" "}
                      <code>&quot;NE&quot;</code> + 1 B versión + 16 B UUID de
                      sesión origen:{" "}
                      <span className="mono">
                        {parsed.envelopeOriginSessionId ?? "No disponible"}
                      </span>
                      ) al reenviar por WebSocket. El inspector separa esos 19 B
                      y analiza los {parsed.totalBytes} bytes puros de la trama
                      NFP (cabecera 24 B + payload {parsed.payloadBytes} B + CRC32{" "}
                      {parsed.crcBytes} B), excluyendo el envelope del CRC32.
                    </p>
                  </>
                ) : (
                  <>
                    <Badge tone="cyan">Trama NFP pura (sin envelope NE)</Badge>
                    <p className="mt-1 text-muted-foreground">
                      Cabecera fija de {parsed.headerBytes} B + payload de{" "}
                      {parsed.payloadBytes} B + CRC32 de {parsed.crcBytes} B ={" "}
                      {parsed.totalBytes} B totales en el cable NFP.
                    </p>
                  </>
                )}
                {parsed.diagnosticMessage && (
                  <p className="mt-2 font-medium text-warning">
                    {parsed.diagnosticMessage}
                  </p>
                )}
              </div>
              <div className="text-right font-mono text-[11px]">
                <div>
                  CRC en cable:{" "}
                  <strong
                    className={
                      parsed.crcMatchesWire === false
                        ? "text-destructive"
                        : "text-primary"
                    }
                  >
                    {parsed.wireCrcHex ?? "No disponible"}
                  </strong>
                </div>
                <div>
                  CRC calculado (cabecera + payload, sin NE ni CRC):{" "}
                  <strong>{parsed.computedCrcHex ?? "No disponible"}</strong>
                </div>
              </div>
            </div>

            <div className="mb-2 text-xs text-muted-foreground">
              Barra proporcional de campos NFP (haz clic en cualquier bloque
              para inspeccionar offset, valor e importancia):
            </div>
            <div className="nfp-bar" data-testid="nfp-proportional-bar">
              {parsed.segments.map((segment) => (
                <button
                  key={segment.key}
                  type="button"
                  className={`nfp-seg tone-${segment.tone} ${activeSegment?.key === segment.key ? "selected" : ""}`}
                  style={{ flexBasis: `${segment.visualWidthPercent}%` }}
                  onClick={() => setSelectedField(segment.key)}
                  title={`${segment.label} (${segment.byteLength} B)`}
                >
                  <span className="nfp-seg-title">{segment.shortLabel}</span>
                  <span className="nfp-seg-bytes">
                    {segment.byteLength} B
                  </span>
                </button>
              ))}
            </div>

            {activeSegment && (
              <div className="my-4 rounded-md border border-primary/30 bg-background/80 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-sm text-primary">
                    {activeSegment.label} ({activeSegment.byteLength} bytes)
                  </strong>
                  <span className="mono text-muted-foreground">
                    {activeSegment.byteLength > 0
                      ? `Offset bytes ${activeSegment.startByte}–${activeSegment.endByte}`
                      : `Offset byte ${activeSegment.startByte} (vacío)`}
                  </span>
                </div>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div>
                    <div className="text-muted-foreground">Valor interpretado</div>
                    <div className="mono mt-1 break-all text-foreground">
                      {activeSegment.interpreted}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Hexadecimal real</div>
                    <div className="mono mt-1 break-all text-primary">
                      {activeSegment.hex}
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-muted-foreground">
                  {activeSegment.meaning}
                </p>
              </div>
            )}

            {parsed.ackSummary && (
              <div className="mb-4 rounded-md border border-success/30 bg-success/5 p-3 text-xs">
                <strong className="text-success">
                  Payload de confirmación ACK (24 bytes decodificados)
                </strong>
                <div className="mono mt-1">
                  Sesión confirmada: {parsed.ackSummary.acknowledgedSessionId} ·
                  Secuencia: {parsed.ackSummary.acknowledgedSequence} · Tipo:{" "}
                  {parsed.ackSummary.acknowledgedFrameType}
                </div>
              </div>
            )}

            <div className="table-scroll my-4">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Campo</th>
                    <th>Offset</th>
                    <th>Tamaño</th>
                    <th>Hexadecimal</th>
                    <th>Valor interpretado</th>
                    <th>Significado</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.segments.map((segment) => (
                    <tr
                      key={segment.key}
                      className={`selectable ${activeSegment?.key === segment.key ? "bg-secondary/40" : ""}`}
                      onClick={() => setSelectedField(segment.key)}
                    >
                      <td className="font-semibold text-primary">
                        {segment.label}
                      </td>
                      <td className="mono">
                        {segment.byteLength > 0
                          ? `${segment.startByte}..${segment.endByte}`
                          : String(segment.startByte)}
                      </td>
                      <td className="mono">{segment.byteLength} B</td>
                      <td className="mono max-w-[240px] truncate">
                        {segment.hex}
                      </td>
                      <td className="mono max-w-[260px] truncate">
                        {segment.interpreted}
                      </td>
                      <td className="whitespace-normal text-muted-foreground">
                        {segment.meaning}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="hex-view">{selected.hexadecimal}</div>
            <p className="mt-3 text-xs text-muted-foreground">
              El registro acotado conserva únicamente los bytes reales de la
              trama NFP emitida o recibida. El contenido de archivos nunca se
              expone en la telemetría distribuida del servidor.
            </p>
          </div>
        </Section>
      )}
    </>
  );
}

export function MetricsScreen() {
  const data = useNetwork();
  const m = data.agentMetricDetails;
  const values = useMemo(
    () => [
      ["Transmisiones originales", data.metrics.agentTransmissions],
      ["Intentos totales", m.totalAttempts],
      ["Envíos por transporte", m.successfulTransportSends],
      ["Retransmisiones (reintentos ARQ)", data.metrics.retransmissions],
      ["Timeouts de ACK", m.timeouts],
      ["ACKs enviados / recibidos", `${m.acksSent} / ${m.acksReceived}`],
      ["ACKs válidos / rechazados", `${m.validAcks} / ${m.rejectedAcks}`],
      ["Tramas duplicadas detectadas", m.duplicateFrames],
      ["Errores de integridad CRC32", data.metrics.crcErrors],
      [
        "Entregadas / fallidas",
        `${m.deliveredTransmissions} / ${m.failedTransmissions}`,
      ],
      [
        "Payload útil TX / RX",
        `${m.payloadBytesTransmitted} / ${m.payloadBytesReceived} B`,
      ],
      ["Total bytes NFP TX / RX", `${m.nfpBytesTransmitted} / ${m.nfpBytesReceived} B`],
      ["RTT (ida y vuelta)", valueWithUnit(data.metrics.rtt, "ms")],
      ["Duración media de entrega", valueWithUnit(m.averageDeliveryDurationMs, "ms")],
    ],
    [data, m],
  );
  return (
    <>
      <PageHeading
        title="Métricas del agente local"
        description="Contadores de confiabilidad Stop-and-Wait ARQ, tasas de bytes y muestras locales obtenidas desde la API del agente."
      />
      <Section title="Contadores de confiabilidad ARQ" icon={<Activity />}>
        <dl className="detail-list p-5" data-testid="agent-metric-details">
          {values.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <div className="overview-grid">
        <Section title="RTT observado (ms)" icon={<Activity />}>
          <NetworkChart metric="rtt" />
        </Section>
        <Section title="Duración de entrega observada (ms)" icon={<Activity />}>
          <NetworkChart metric="duration" />
        </Section>
      </div>
      <Section title="Rendimiento por transferencia" icon={<FileUp />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Archivo</th>
                <th>Estado</th>
                <th>Duración</th>
                <th>Goodput (datos útiles)</th>
                <th>Tasa NFP (con cabecera/reintentos)</th>
                <th>Retransmisiones</th>
              </tr>
            </thead>
            <tbody>
              {data.transfers.map((transfer) => (
                <tr key={transfer.id}>
                  <td>{transfer.name}</td>
                  <td>
                    {translateTransferStatus(
                      transfer.rawStatus ?? transfer.status,
                    )}{" "}
                    ({transfer.rawStatus ?? transfer.status})
                  </td>
                  <td>{transfer.duration}</td>
                  <td>
                    {valueWithUnit(transfer.goodputBytesPerSecond, "B/s")}
                  </td>
                  <td>{valueWithUnit(transfer.nfpBytesPerSecond, "B/s")}</td>
                  <td>{transfer.retransmissions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <PersistenceHealth
        value={data.agentPersistence}
        scope="Agente"
        testScope="agent"
      />
    </>
  );
}
