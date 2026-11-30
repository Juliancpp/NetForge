"""Bounded one-shot logical fault rules for NetForge experiments."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID, uuid4

from netforge.protocol import FrameType


class FaultType(StrEnum):
    DROP_FRAME = "drop_frame"
    DROP_ACK = "drop_ack"
    CORRUPT_FRAME = "corrupt_frame"
    PAUSE_LINK = "pause_link"


@dataclass(slots=True)
class FaultRule:
    rule_id: UUID
    fault_type: FaultType
    source_node_id: str | None = None
    destination_node_id: str | None = None
    frame_type: FrameType | None = None
    triggered: bool = False

    def public(self) -> dict[str, object]:
        return {
            "rule_id": str(self.rule_id),
            "type": self.fault_type,
            "status": "triggered" if self.triggered else "armed",
            "source_node_id": self.source_node_id,
            "destination_node_id": self.destination_node_id,
            "frame_type": self.frame_type.name if self.frame_type else None,
        }


class FaultEngine:
    def __init__(self) -> None:
        self.rules: list[FaultRule] = []
        self.paused_links: set[tuple[str | None, str | None]] = set()

    def arm(
        self,
        fault_type: FaultType,
        source_node_id: str | None = None,
        destination_node_id: str | None = None,
        frame_type: FrameType | None = None,
    ) -> FaultRule:
        rule = FaultRule(uuid4(), fault_type, source_node_id, destination_node_id, frame_type)
        self.rules.append(rule)
        return rule

    def match(
        self,
        frame_type: FrameType,
        source_node_id: str,
        destination_node_id: str | None,
        confirmed_type: FrameType | None = None,
    ) -> FaultRule | None:
        desired = FaultType.DROP_ACK if frame_type is FrameType.ACK else None
        for rule in self.rules:
            if rule.triggered or (desired is not None and rule.fault_type is not desired):
                continue
            if desired is None and rule.fault_type is FaultType.DROP_ACK:
                continue
            if rule.source_node_id not in (None, source_node_id):
                continue
            if rule.destination_node_id not in (None, destination_node_id):
                continue
            effective_type = confirmed_type if frame_type is FrameType.ACK else frame_type
            if rule.frame_type is not None and rule.frame_type is not effective_type:
                continue
            rule.triggered = True
            return rule
        return None

    def pause(self, source_node_id: str | None, destination_node_id: str | None) -> None:
        self.paused_links.add((source_node_id, destination_node_id))

    def restore(self, source_node_id: str | None, destination_node_id: str | None) -> bool:
        key = (source_node_id, destination_node_id)
        if key not in self.paused_links:
            return False
        self.paused_links.remove(key)
        return True

    def is_paused(self, source_node_id: str, destination_node_id: str | None) -> bool:
        return (source_node_id, destination_node_id) in self.paused_links
