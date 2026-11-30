# NetForge F07 reliability

F07 applies Stop-and-Wait to one pending DATA transmission per Agent session. The Agent
stores the original bytes before transmission and uses the F03 ACK validator against the
origin session UUID carried by the `NE` envelope.

`WAITING_ACK` advances to `DELIVERED` only after a valid ACK. On timeout it enters
`RETRANSMITTING` and sends the identical bytes, sequence and CRC. After three retries
(four total attempts) it becomes `FAILED`. Disconnect cancels a pending transmission;
no old transmission is reused under a new session.

The receiver keys duplicate suppression by origin session, source/destination MAC,
VLAN, sequence and frame type. A duplicate is not delivered twice but is ACKed again.
This is at-most-once delivery within the bounded in-memory session window, not a
distributed exactly-once guarantee across process restarts.

RTT is reported only for ACKs without retries. Delivery duration includes retries.
TCP already delivers WebSocket messages reliably; these NFP mechanisms deliberately
model a reliable logical link above TCP for laboratory experiments.

F07.2C exposes bounded Agent counters and monotonic timing samples. RTT excludes
retransmitted transmissions; delivery duration includes the complete retry interval.

The final ARQ gate also verifies that simultaneous A↔B traffic does not deadlock,
local concurrent submissions preserve one Stop-and-Wait pending frame, and disconnect
or VLAN reassignment invalidates the old pending transmission. A late ACK cannot change
a terminal result or confirm a later session. Duplicate retention is in-memory and
bounded by the session/process lifetime; exactly-once delivery across restarts remains
outside the guarantee. Distributed Agent-to-Server telemetry remains deferred to F09.
