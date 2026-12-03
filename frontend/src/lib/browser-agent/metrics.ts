import type { BrowserAgentMetricsSnapshot } from "./types";

type CounterName =
  | "original_transmissions"
  | "total_attempts"
  | "successful_transport_sends"
  | "retransmissions"
  | "timeouts"
  | "acks_sent"
  | "acks_received"
  | "valid_acks"
  | "rejected_acks"
  | "duplicate_frames"
  | "crc_errors"
  | "filtered_frames"
  | "delivered_transmissions"
  | "failed_transmissions"
  | "received_application_messages"
  | "payload_bytes_transmitted"
  | "payload_bytes_received"
  | "nfp_bytes_transmitted"
  | "nfp_bytes_received";

const COUNTERS: readonly CounterName[] = [
  "original_transmissions",
  "total_attempts",
  "successful_transport_sends",
  "retransmissions",
  "timeouts",
  "acks_sent",
  "acks_received",
  "valid_acks",
  "rejected_acks",
  "duplicate_frames",
  "crc_errors",
  "filtered_frames",
  "delivered_transmissions",
  "failed_transmissions",
  "received_application_messages",
  "payload_bytes_transmitted",
  "payload_bytes_received",
  "nfp_bytes_transmitted",
  "nfp_bytes_received",
];

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export class BrowserAgentMetrics {
  readonly #counters: Record<CounterName, number>;
  readonly #rttSamples: number[] = [];
  readonly #deliverySamples: number[] = [];

  constructor(private readonly sampleLimit: number) {
    this.#counters = Object.fromEntries(
      COUNTERS.map((name) => [name, 0]),
    ) as Record<CounterName, number>;
  }

  increment(name: CounterName, amount = 1): void {
    if (!Number.isSafeInteger(amount) || amount < 0)
      throw new RangeError(
        "metric increments must be non-negative safe integers",
      );
    this.#counters[name] += amount;
  }

  recordDelivery(durationMs: number, rttEligible: boolean): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.#deliverySamples.push(durationMs);
    if (this.#deliverySamples.length > this.sampleLimit)
      this.#deliverySamples.shift();
    if (rttEligible) {
      this.#rttSamples.push(durationMs);
      if (this.#rttSamples.length > this.sampleLimit) this.#rttSamples.shift();
    }
  }

  snapshot(): BrowserAgentMetricsSnapshot {
    const rtt = this.#rttSamples;
    const delivery = this.#deliverySamples;
    return {
      ...this.#counters,
      rtt_sample_count: rtt.length,
      last_rtt_ms: rtt.at(-1) ?? null,
      average_rtt_ms: average(rtt),
      minimum_rtt_ms: rtt.length ? Math.min(...rtt) : null,
      maximum_rtt_ms: rtt.length ? Math.max(...rtt) : null,
      last_delivery_duration_ms: delivery.at(-1) ?? null,
      average_delivery_duration_ms: average(delivery),
    };
  }
}
