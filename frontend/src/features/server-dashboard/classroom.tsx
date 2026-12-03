import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toDataURL } from "qrcode";
import {
  ArrowRight,
  Check,
  Copy,
  Network,
  RadioTower,
  School,
  Server,
} from "lucide-react";

import { Badge, Empty, PageHeading, Section } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { getClassroomEndpoints, type ClassroomEndpoints } from "@/lib/api/config";
import { getClassroomInfo } from "@/lib/classroom/api";
import {
  translateBackendError,
  translateClientType,
  translateNodeStatus,
  translateTelemetryStatus,
} from "@/lib/i18n/es";
import { useNetwork } from "@/services/network";

function fallbackCopy(value: string): void {
  const input = document.createElement("textarea");
  input.value = value;
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.append(input);
  input.select();
  document.execCommand("copy");
  input.remove();
}

function copyText(value: string, onDone: () => void): void {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard
      .writeText(value)
      .then(onDone, () => {
        fallbackCopy(value);
        onDone();
      });
    return;
  }
  fallbackCopy(value);
  onDone();
}

export function ClassroomDashboard() {
  const network = useNetwork();
  const [endpoints, setEndpoints] = useState<ClassroomEndpoints>(() =>
    getClassroomEndpoints(false),
  );
  const [serverHost, setServerHost] = useState<string>(
    () =>
      import.meta.env["VITE_NETFORGE_CLASSROOM_SERVER_LABEL"] ??
      "Host del Servidor",
  );
  const [info, setInfo] = useState<Awaited<
    ReturnType<typeof getClassroomInfo>
  > | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apName =
    import.meta.env["VITE_NETFORGE_CLASSROOM_AP_NAME"] ??
    "AP declarado: no configurado";

  useEffect(() => {
    let active = true;
    const resolved = getClassroomEndpoints();
    setEndpoints(resolved);
    setServerHost(
      import.meta.env["VITE_NETFORGE_CLASSROOM_SERVER_LABEL"] ??
        window.location.hostname,
    );
    const load = () =>
      void getClassroomInfo(resolved.serverRestUrl).then(
        (value) => {
          if (active) {
            setInfo(value);
            setError(null);
          }
        },
        (caught: unknown) => {
          if (active) {
            setError(
              caught instanceof Error
                ? translateBackendError(caught.message)
                : "API del aula no disponible",
            );
          }
        },
      );
    load();
    const timer = window.setInterval(load, 1000);
    setQrError(null);
    void toDataURL(resolved.joinUrl, {
      width: 260,
      margin: 2,
      errorCorrectionLevel: "M",
    }).then(
      (value) => {
        if (active) {
          setQr(value);
          setQrError(null);
        }
      },
      (caught: unknown) => {
        if (active) {
          setQr(null);
          setQrError(
            caught instanceof Error
              ? caught.message
              : "No se pudo generar el código QR local.",
          );
        }
      },
    );
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <PageHeading
        title={info?.name ?? "Aula interactiva"}
        description="Acceso para estudiantes con código QR, registro en tiempo real de participantes y contexto físico declarado."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={info?.enabled ? "success" : "warning"}>
              {info?.enabled ? "ABIERTA" : "CERRADA"}
            </Badge>
            <Button variant="outline" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "topology" }}>
                Topología
                <ArrowRight size={14} />
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "flow" }}>
                Flujo NFP
                <ArrowRight size={14} />
              </Link>
            </Button>
          </div>
        }
      />
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {info && (
        <div className="statusbar">
          <span>
            Participantes{" "}
            <span className="mono ml-2">
              {info.online_participants} / {info.max_sessions}
            </span>
          </span>
          <span>
            Browser (WebSocket){" "}
            <span className="mono ml-2">{info.clients.browser}</span>
          </span>
          <span>
            Native (Python){" "}
            <span className="mono ml-2">{info.clients.native}</span>
          </span>
          <span>
            Desconocido{" "}
            <span className="mono ml-2">{info.clients.unknown}</span>
          </span>
          <span className="ml-auto">
            TTL de ticket de un uso{" "}
            <span className="mono ml-2">{info.ticket_ttl_seconds}s</span>
          </span>
        </div>
      )}
      <div className="classroom-admin-grid">
        <Section title="Enlace de ingreso de participantes" icon={<School />}>
          <div className="classroom-admin-card">
            {qr ? (
              <img
                className="classroom-qr"
                src={qr}
                alt={`Código QR para ${endpoints.joinUrl}`}
              />
            ) : (
              <div className="classroom-qr-placeholder">
                {qrError ?? "Generando código QR local…"}
              </div>
            )}
            <code>{endpoints.joinUrl}</code>
            <Button
              variant="outline"
              onClick={() => copyText(endpoints.joinUrl, () => setCopied(true))}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? "Copiado" : "Copiar enlace"}
            </Button>
            <p>
              Código de admisión:{" "}
              {info?.admission_required ? "requerido" : "no requerido"}. El
              código y el token administrativo nunca se exponen en este panel.
            </p>
          </div>
        </Section>
        <Section title="Topología física declarada y lógica NFP" icon={<Network />}>
          <div className="classroom-topology-summary">
            <div>
              <RadioTower />
              <strong>{apName}</strong>
              <span>WLAN física · declarada por el docente/administrador</span>
            </div>
            <div>
              <Server />
              <strong>{serverHost}</strong>
              <span>Host del Servidor · API REST + WebSocket NFP</span>
            </div>
            <div>
              <Network />
              <strong>Switch lógico NFP</strong>
              <span>Conmutación MAC y VLAN dentro de NetForge</span>
            </div>
          </div>
          <p className="classroom-admin-note">
            Los navegadores no pueden detectar SSID, MAC física Wi‑Fi, RSSI,
            banda ni canal. Aquí no se infieren mediciones de radiofrecuencia.
          </p>
        </Section>
      </div>
      <Section
        title={`${network.agents.length} participantes registrados`}
        icon={<Network />}
      >
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>NODO</th>
                <th>CLIENTE</th>
                <th>MAC VIRTUAL</th>
                <th>VLAN</th>
                <th>SESIÓN</th>
                <th>ESTADO</th>
                <th>TELEMETRÍA</th>
              </tr>
            </thead>
            <tbody>
              {network.agents.map((agent) => {
                const telemetry = network.distributedTelemetry.find(
                  (item) => item.sessionId === agent.sessionId,
                );
                return (
                  <tr key={agent.sessionId ?? agent.id}>
                    <td>{agent.id}</td>
                    <td>
                      {translateClientType(agent.clientType)} (
                      {agent.clientType ?? "desconocido"})
                    </td>
                    <td className="mono">{agent.mac}</td>
                    <td>VLAN {agent.vlan}</td>
                    <td className="mono">{agent.sessionId}</td>
                    <td>
                      <Badge
                        tone={agent.status === "online" ? "success" : "muted"}
                      >
                        {translateNodeStatus(agent.status)}
                      </Badge>
                    </td>
                    <td>
                      {translateTelemetryStatus(
                        telemetry?.status ?? "NOT_REPORTED",
                      )}{" "}
                      ({telemetry?.status ?? "NOT_REPORTED"})
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!network.agents.length && (
          <Empty>Todavía no hay participantes conectados al aula.</Empty>
        )}
      </Section>
    </>
  );
}
