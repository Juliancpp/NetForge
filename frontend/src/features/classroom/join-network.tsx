import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { LogOut, MessageSquare, Network, Send, Wifi } from "lucide-react";

import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import {
  BrowserAgentEngine,
  createEphemeralBrowserIdentity,
  type BrowserAgentSnapshot,
} from "@/lib/browser-agent";
import { getClassroomEndpoints } from "@/lib/api/config";
import { getClassroomInfo, requestAdmission } from "@/lib/classroom/api";

function aliasPrefix(alias: string): string {
  const normalized = alias
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 36);
  if (!normalized) {
    throw new Error("Enter an alias containing letters or digits.");
  }
  return `BROWSER-${normalized}`;
}

export function JoinNetwork() {
  const endpoints = useMemo(() => getClassroomEndpoints(), []);
  const engineRef = useRef<BrowserAgentEngine | null>(null);
  const [alias, setAlias] = useState("");
  const [code, setCode] = useState("");
  const [labName, setLabName] = useState("NetForge Classroom");
  const [classroomEnabled, setClassroomEnabled] = useState(true);
  const [admissionRequired, setAdmissionRequired] = useState(true);
  const [snapshot, setSnapshot] = useState<BrowserAgentSnapshot | null>(null);
  const [destination, setDestination] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getClassroomInfo(endpoints.serverRestUrl).then(
      (info) => {
        if (!active) return;
        setLabName(info.name);
        setClassroomEnabled(info.enabled);
        setAdmissionRequired(info.admission_required);
        if (!info.enabled) setError("This classroom is currently closed.");
      },
      (caught: unknown) => {
        if (active) {
          setError(
            caught instanceof Error ? caught.message : "Classroom unavailable.",
          );
        }
      },
    );
    return () => {
      active = false;
      const engine = engineRef.current;
      engineRef.current = null;
      if (engine) void engine.dispose();
    };
  }, [endpoints.serverRestUrl]);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const identity = createEphemeralBrowserIdentity(
        aliasPrefix(alias.trim()),
      );
      const admissionCode = admissionRequired ? code : null;
      const fetchAdmission = async () => {
        const next = await requestAdmission(endpoints.serverRestUrl, {
          node_id: identity.nodeId,
          virtual_mac: identity.virtualMac,
          code: admissionCode,
        });
        return {
          ticket: next.ticket,
          expiresInSeconds: next.expires_in_seconds,
        };
      };
      const initialAdmission = await fetchAdmission();
      const engine = new BrowserAgentEngine(identity, {
        serverRestUrl: endpoints.serverRestUrl,
        serverWebSocketUrl: endpoints.serverNfpUrl,
        admissionTicket: initialAdmission.ticket,
        admissionTicketExpiresInMs:
          initialAdmission.expiresInSeconds * 1_000,
        requestAdmissionTicket: fetchAdmission,
      });
      const unsubscribe = engine.subscribe((next) => setSnapshot(next));
      engineRef.current = engine;
      try {
        setSnapshot(await engine.connect());
      } catch (caught) {
        unsubscribe();
        engineRef.current = null;
        await engine.dispose();
        throw caught;
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to join the classroom.",
      );
    } finally {
      setBusy(false);
    }
  }

  function handleJoinSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      busy ||
      !classroomEnabled ||
      !alias.trim() ||
      (admissionRequired && !code)
    ) {
      return;
    }
    void join();
  }

  async function leave() {
    const engine = engineRef.current;
    engineRef.current = null;
    if (engine) await engine.dispose();
    setSnapshot(null);
    setDestination("");
    setMessage("");
    setCode("");
    setError(null);
  }

  function send() {
    if (!engineRef.current || !destination || !message.trim()) return;
    try {
      engineRef.current.sendMessage(destination, message.trim());
      setSnapshot(engineRef.current.getSnapshot());
      setMessage("");
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Message could not be sent.",
      );
    }
  }

  if (!snapshot) {
    return (
      <main className="classroom-shell">
        <section className="join-card" aria-labelledby="join-title">
          <div className="brand classroom-brand">
            <span className="brand-mark">
              <Network />
            </span>
            <div>
              <div className="brand-name">NetForge</div>
              <div className="brand-caption">Classroom Edition</div>
            </div>
          </div>
          <form className="join-body" onSubmit={handleJoinSubmit}>
            <Badge tone="cyan">WLAN LABORATORY</Badge>
            <h1 id="join-title">Join {labName}</h1>
            <p>
              Run a real NFP Agent in this browser. No local installation is
              required.
            </p>
            <label className="field-label">
              Participant alias
              <input
                data-testid="join-alias"
                value={alias}
                maxLength={36}
                autoComplete="nickname"
                onChange={(event) => setAlias(event.target.value)}
              />
            </label>
            {admissionRequired && (
              <label className="field-label">
                Admission code
                <input
                  data-testid="join-code"
                  value={code}
                  maxLength={128}
                  type="password"
                  autoComplete="one-time-code"
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
            )}
            {error && (
              <div className="notice" role="alert">
                {error}
              </div>
            )}
            <Button
              type="submit"
              data-testid="join-network"
              size="lg"
              disabled={
                busy ||
                !classroomEnabled ||
                !alias.trim() ||
                (admissionRequired && !code)
              }
            >
              <Wifi />
              {busy ? "Joining…" : "Join Network"}
            </Button>
            <p className="classroom-warning">
              Use only on the controlled laboratory WLAN. HTTP and WS do not
              encrypt traffic.
            </p>
          </form>
        </section>
      </main>
    );
  }

  const peers = snapshot.peers.filter(
    (peer) => peer.sessionId !== snapshot.session?.sessionId,
  );
  const workspaceError =
    error ?? snapshot.lastError ?? snapshot.peerDiscovery.lastError;
  return (
    <main className="classroom-shell workspace-mode">
      <section className="classroom-workspace">
        <header className="classroom-workspace-header">
          <div>
            <div className="brand-name">{alias}</div>
            <div className="brand-caption">{snapshot.identity.nodeId}</div>
          </div>
          <Badge
            tone={
              snapshot.connectionState === "CONNECTED" ? "success" : "warning"
            }
          >
            {snapshot.connectionState}
          </Badge>
          <Button variant="outline" onClick={() => void leave()}>
            <LogOut />
            Disconnect
          </Button>
        </header>
        {workspaceError && (
          <div className="notice" role="alert">
            {workspaceError}
          </div>
        )}
        <div className="classroom-metrics">
          <div>
            <span>Virtual MAC</span>
            <strong>{snapshot.identity.virtualMac}</strong>
          </div>
          <div>
            <span>Session</span>
            <strong>{snapshot.session?.sessionId ?? "Unavailable"}</strong>
          </div>
          <div>
            <span>VLAN</span>
            <strong>{snapshot.session?.vlanId ?? "—"}</strong>
          </div>
          <div>
            <span>Discovery</span>
            <strong>{snapshot.peerDiscovery.state}</strong>
          </div>
          <div>
            <span>RTT</span>
            <strong>
              {snapshot.metrics.last_rtt_ms?.toFixed(1) ?? "—"} ms
            </strong>
          </div>
          <div>
            <span>Retransmissions / CRC</span>
            <strong>
              {snapshot.metrics.retransmissions} / {snapshot.metrics.crc_errors}
            </strong>
          </div>
          <div>
            <span>Delivered</span>
            <strong>{snapshot.metrics.delivered_transmissions}</strong>
          </div>
          <div>
            <span>Failed</span>
            <strong>{snapshot.metrics.failed_transmissions}</strong>
          </div>
          <div>
            <span>Duplicates</span>
            <strong>{snapshot.metrics.duplicate_frames}</strong>
          </div>
        </div>
        <div className="classroom-grid">
          <section className="section">
            <div className="section-heading">
              <h2>
                <Network />
                Peers ({peers.length})
              </h2>
            </div>
            <div className="classroom-peers">
              {peers.length ? (
                peers.map((peer) => (
                  <button
                    key={peer.sessionId}
                    type="button"
                    className={
                      destination === peer.virtualMac ? "selected" : ""
                    }
                    disabled={
                      peer.status !== "online" ||
                      peer.vlanId !== snapshot.session?.vlanId
                    }
                    onClick={() => setDestination(peer.virtualMac)}
                  >
                    <strong>{peer.nodeId}</strong>
                    <span>
                      {peer.virtualMac} · VLAN {peer.vlanId} · {peer.status}
                    </span>
                  </button>
                ))
              ) : (
                <p className="empty">No peers discovered.</p>
              )}
            </div>
          </section>
          <section className="section messages-panel">
            <div className="section-heading">
              <h2>
                <MessageSquare />
                Messages
              </h2>
            </div>
            <div className="classroom-message-list">
              {snapshot.receivedMessages.map((item) => (
                <article key={item.messageId} className="message">
                  <p>{item.text ?? "Binary DATA"}</p>
                  <span>
                    {item.sourceMac} · seq {item.sequenceNumber}
                  </span>
                </article>
              ))}
              {snapshot.transmissions.map((item) => (
                <article key={item.transmissionId} className="message outgoing">
                  <p>DATA to {item.destinationMac}</p>
                  <span>
                    {item.state} · attempts {item.attemptCount}
                    {item.rttMs !== null
                      ? ` · RTT ${item.rttMs.toFixed(1)} ms`
                      : ""}
                    {item.state === "FAILED" && item.completionReason
                      ? ` · ${item.completionReason}`
                      : ""}
                  </span>
                </article>
              ))}
              {snapshot.pendingTransmission && (
                <article
                  key={snapshot.pendingTransmission.transmissionId}
                  className="message outgoing"
                >
                  <p>DATA to {snapshot.pendingTransmission.destinationMac}</p>
                  <span>
                    {snapshot.pendingTransmission.state} · attempts{" "}
                    {snapshot.pendingTransmission.attemptCount}
                  </span>
                </article>
              )}
            </div>
            <div className="message-compose">
              <input
                aria-label="Message"
                value={message}
                maxLength={1500}
                placeholder={destination ? "Write a message…" : "Select a peer"}
                disabled={!destination || snapshot.pendingTransmission !== null}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") send();
                }}
              />
              <Button
                aria-label="Send message"
                disabled={
                  !destination ||
                  !message.trim() ||
                  snapshot.pendingTransmission !== null
                }
                onClick={send}
              >
                <Send />
              </Button>
            </div>
          </section>
        </div>
        <p className="classroom-warning">
          File transfer from Browser Agents is not implemented. Use the Native
          Agent for files.
        </p>
      </section>
    </main>
  );
}
