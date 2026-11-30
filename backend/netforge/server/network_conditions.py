"""Deterministic, logical per-flow network conditions."""

from __future__ import annotations

import random
from dataclasses import dataclass


@dataclass(slots=True)
class NetworkCondition:
    condition_id: str
    source_node_id: str | None = None
    destination_node_id: str | None = None
    latency_ms: float = 0
    jitter_ms: float = 0
    packet_loss: float = 0
    bit_error_rate: float = 0
    active: bool = True

    def __post_init__(self) -> None:
        if not 0 <= self.latency_ms <= 5000 or not 0 <= self.jitter_ms <= 2000:
            raise ValueError("latency/jitter out of range")
        if not 0 <= self.packet_loss <= 100 or not 0 <= self.bit_error_rate <= 1:
            raise ValueError("packet_loss/bit_error_rate out of range")
        if self.source_node_id is None and self.destination_node_id is None:
            raise ValueError("condition must identify a directed flow")

    def public(self) -> dict[str, object]:
        return {
            "condition_id": self.condition_id,
            "source_node_id": self.source_node_id,
            "destination_node_id": self.destination_node_id,
            "latency_ms": self.latency_ms,
            "jitter_ms": self.jitter_ms,
            "packet_loss": self.packet_loss,
            "bit_error_rate": self.bit_error_rate,
            "active": self.active,
        }


class NetworkConditions:
    def __init__(self, seed: int | None = None) -> None:
        self.conditions: dict[str, NetworkCondition] = {}
        self.random = random.Random(seed)

    def put(self, condition: NetworkCondition) -> NetworkCondition:
        if condition.condition_id in self.conditions:
            raise ValueError("condition_id already exists")
        self.conditions[condition.condition_id] = condition
        return condition

    def replace(self, condition: NetworkCondition) -> NetworkCondition:
        self.conditions[condition.condition_id] = condition
        return condition

    def delete(self, condition_id: str | None = None) -> int:
        if condition_id is None:
            count = len(self.conditions)
            self.conditions.clear()
            return count
        return int(self.conditions.pop(condition_id, None) is not None)

    def match(self, source: str, destination: str | None) -> NetworkCondition | None:
        for condition in self.conditions.values():
            if (
                condition.active
                and condition.source_node_id in (None, source)
                and condition.destination_node_id in (None, destination)
            ):
                return condition
        return None

    def delay_seconds(self, condition: NetworkCondition | None) -> float:
        if condition is None:
            return 0.0
        jitter = self.random.uniform(-condition.jitter_ms, condition.jitter_ms)
        return max(0.0, condition.latency_ms + jitter) / 1000

    def packet_lost(self, condition: NetworkCondition | None) -> bool:
        return condition is not None and self.random.random() < condition.packet_loss / 100

    def corrupt_payload(self, raw: bytes, condition: NetworkCondition | None) -> bytes:
        if condition is None or condition.bit_error_rate == 0:
            return raw
        data = bytearray(raw)
        payload_start = 19 + 24 if raw.startswith(b"NE") else 24
        payload_end = len(raw) - 4
        if payload_start >= payload_end:
            return raw
        for index in range(payload_start, payload_end):
            for bit in range(8):
                if self.random.random() < condition.bit_error_rate:
                    data[index] ^= 1 << bit
        return bytes(data)
