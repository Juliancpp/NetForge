"""Bounded counters and monotonic timing samples for one Agent."""

from collections import deque
from statistics import mean


class AgentMetrics:
    def __init__(self, sample_limit: int = 300) -> None:
        names = (
            "original_transmissions",
            "total_attempts",
            "successful_transport_sends",
            "retransmissions",
            "acks_sent",
            "acks_received",
            "valid_acks",
            "rejected_acks",
            "timeouts",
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
        )
        self.counters = {name: 0 for name in names}
        self.rtt_samples = deque(maxlen=sample_limit)
        self.delivery_samples = deque(maxlen=sample_limit)

    def inc(self, name: str, amount: int = 1) -> None:
        self.counters[name] = self.counters.get(name, 0) + amount

    def public(self) -> dict[str, object]:
        rtt, delivery = list(self.rtt_samples), list(self.delivery_samples)
        return {
            **self.counters,
            "last_rtt_ms": rtt[-1] if rtt else None,
            "average_rtt_ms": mean(rtt) if rtt else None,
            "minimum_rtt_ms": min(rtt) if rtt else None,
            "maximum_rtt_ms": max(rtt) if rtt else None,
            "rtt_sample_count": len(rtt),
            "last_delivery_duration_ms": delivery[-1] if delivery else None,
            "average_delivery_duration_ms": mean(delivery) if delivery else None,
            "measurement_unit": "milliseconds; monotonic clock",
        }
