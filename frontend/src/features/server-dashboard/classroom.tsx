import { useEffect, useState } from "react";
import { toDataURL } from "qrcode";
import { Check, Copy, Network, RadioTower, School, Server } from "lucide-react";

import { Badge, Empty, PageHeading, Section } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { getClassroomEndpoints, type ClassroomEndpoints } from "@/lib/api/config";
import { getClassroomInfo } from "@/lib/classroom/api";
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
      import.meta.env["VITE_NETFORGE_CLASSROOM_SERVER_LABEL"] ?? "Server host",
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
    "Declared AP: not configured";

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
                ? caught.message
                : "Classroom API unavailable",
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
              : "Unable to generate local QR code.",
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
        title={info?.name ?? "Classroom"}
        description="Join access, participant registry, and declared physical laboratory context."
        action={
          <Badge tone={info?.enabled ? "success" : "warning"}>
            {info?.enabled ? "OPEN" : "CLOSED"}
          </Badge>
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
            Participants{" "}
            <span className="mono ml-2">
              {info.online_participants} / {info.max_sessions}
            </span>
          </span>
          <span>
            Browser <span className="mono ml-2">{info.clients.browser}</span>
          </span>
          <span>
            Native <span className="mono ml-2">{info.clients.native}</span>
          </span>
          <span>
            Unknown <span className="mono ml-2">{info.clients.unknown}</span>
          </span>
          <span className="ml-auto">
            Single-use ticket TTL{" "}
            <span className="mono ml-2">{info.ticket_ttl_seconds}s</span>
          </span>
        </div>
      )}
      <div className="classroom-admin-grid">
        <Section title="Participant Join URL" icon={<School />}>
          <div className="classroom-admin-card">
            {qr ? (
              <img
                className="classroom-qr"
                src={qr}
                alt={`QR code for ${endpoints.joinUrl}`}
              />
            ) : (
              <div className="classroom-qr-placeholder">
                {qrError ?? "Generating local QR…"}
              </div>
            )}
            <code>{endpoints.joinUrl}</code>
            <Button
              variant="outline"
              onClick={() => copyText(endpoints.joinUrl, () => setCopied(true))}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? "Copied" : "Copy link"}
            </Button>
            <p>
              Admission code:{" "}
              {info?.admission_required ? "required" : "not required"}. The code
              and administrator token are never returned to this dashboard.
            </p>
          </div>
        </Section>
        <Section title="Physical and logical topology" icon={<Network />}>
          <div className="classroom-topology-summary">
            <div>
              <RadioTower />
              <strong>{apName}</strong>
              <span>Physical WLAN · administrator declared</span>
            </div>
            <div>
              <Server />
              <strong>{serverHost}</strong>
              <span>Server host · REST + NFP WebSocket</span>
            </div>
            <div>
              <Network />
              <strong>Logical NFP Switch</strong>
              <span>VLAN switching inside NetForge</span>
            </div>
          </div>
          <p className="classroom-admin-note">
            Browsers cannot detect SSID, physical MAC, RSSI, band, or channel.
            No physical measurement is inferred here.
          </p>
        </Section>
      </div>
      <Section
        title={`${network.agents.length} registered participants`}
        icon={<Network />}
      >
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>NODE</th>
                <th>CLIENT</th>
                <th>MAC</th>
                <th>VLAN</th>
                <th>SESSION</th>
                <th>STATUS</th>
                <th>TELEMETRY</th>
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
                    <td>{agent.clientType ?? "unknown"}</td>
                    <td className="mono">{agent.mac}</td>
                    <td>{agent.vlan}</td>
                    <td className="mono">{agent.sessionId}</td>
                    <td>
                      <Badge
                        tone={agent.status === "online" ? "success" : "muted"}
                      >
                        {agent.status}
                      </Badge>
                    </td>
                    <td>{telemetry?.status ?? "NOT_REPORTED"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!network.agents.length && (
          <Empty>No participants connected yet.</Empty>
        )}
      </Section>
    </>
  );
}
