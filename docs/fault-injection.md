# NetForge F07 fault injection

Faults are logical Server experiments, never WLAN measurements. One-shot rules are
armed through protected `POST /api/v1/faults` with `fault_type` (`drop_frame` or
`drop_ack`) and optional source/destination node IDs. They are consumed on the first
eligible frame and exposed by `GET /api/v1/faults`.

Fault matching happens after ingress NFP validation and switching decision but before
WebSocket delivery. A dropped DATA therefore produces an Agent timeout; a dropped ACK
produces a retransmission that the receiver deduplicates and ACKs again. No fault rule
is accepted from an Agent control message.

F07.2B adds directed pause links and network conditions. Conditions use latency
(0–5000 ms), jitter (0–2000 ms), packet loss (0–100%) and BER (0–1). These are
logical server conditions, never WLAN measurements. BER tests payload bits only and
preserves the envelope, NFP header and original CRC. Delivery uses a bounded monotonic
priority queue; overflow emits `SCHEDULER_OVERFLOW` and shutdown cancels queued work.
