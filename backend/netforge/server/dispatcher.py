"""Validated NFP ingress plus logical-switch delivery, without ARQ policy."""

from __future__ import annotations

from dataclasses import dataclass
from time import monotonic
from uuid import UUID

from netforge.protocol import (
    ForwardingEnvelope,
    FrameType,
    NFPError,
    decode_ack_payload,
    decode_frame,
    encode_envelope,
)

from .connections import ConnectionManager
from .events import EventBus
from .faults import FaultEngine, FaultType
from .forwarding import ForwardAction, ForwardingDecision
from .registry import NodeRegistry, UnknownSessionError
from .scheduler import ScheduledDelivery
from .switching import SwitchingEngine


@dataclass(slots=True)
class SwitchingMetrics:
    frames_received: int = 0
    frames_forwarded: int = 0
    flooded_frames: int = 0
    flood_copies: int = 0
    filtered_frames: int = 0
    dropped_frames: int = 0
    vlan_drops: int = 0
    crc_errors: int = 0

    def public(self) -> dict[str, int]:
        return {
            "frames_received": self.frames_received,
            "frames_forwarded": self.frames_forwarded,
            "flooded_frames": self.flooded_frames,
            "flood_copies": self.flood_copies,
            "filtered_frames": self.filtered_frames,
            "dropped_frames": self.dropped_frames,
            "vlan_drops": self.vlan_drops,
            "crc_errors": self.crc_errors,
        }


class FrameDispatcher:
    def __init__(
        self,
        registry: NodeRegistry,
        connections: ConnectionManager,
        switching: SwitchingEngine,
        events: EventBus,
        faults: FaultEngine,
        conditions,
        scheduler,
    ) -> None:
        self._registry = registry
        self._connections = connections
        self._switching = switching
        self._events = events
        self._faults = faults
        self._conditions = conditions
        self._scheduler = scheduler
        self.metrics = SwitchingMetrics()

    async def receive(self, session_id: UUID, raw: bytes) -> ForwardingDecision:
        """Trust socket session, decode NFP, learn, decide, then envelope-deliver."""
        try:
            node = await self._registry.get(session_id)
        except UnknownSessionError:
            self._events.emit("FRAME_REJECTED", "frame from unknown session", session_id=session_id)
            raise
        try:
            frame = decode_frame(raw)
        except NFPError as exc:
            if exc.__class__.__name__ == "CRCMismatchError":
                self.metrics.crc_errors += 1
            self._events.emit(
                "FRAME_REJECTED",
                "invalid NFP frame",
                session_id=session_id,
                node_id=node.node_id,
                details={"error": str(exc)},
            )
            raise
        if frame.source_mac != node.virtual_mac or frame.vlan_id != node.vlan_id:
            message = "frame source MAC or VLAN does not match registered identity"
            self._events.emit(
                "FRAME_REJECTED",
                message,
                session_id=session_id,
                node_id=node.node_id,
            )
            raise NFPError(message)
        self.metrics.frames_received += 1
        previous = await self._switching._mac_table.lookup(node.vlan_id, frame.source_mac)
        decision = await self._switching.decide(
            session_id, frame, await self._connections.connected_sessions()
        )
        self._events.emit(
            "MAC_LEARNED" if previous is None else "MAC_REFRESHED",
            "source MAC learned on logical port",
            session_id=session_id,
            node_id=node.node_id,
            details={"vlan_id": node.vlan_id},
        )
        self._events.emit(
            "FRAME_RECEIVED",
            "valid NFP frame accepted by logical switch",
            session_id=session_id,
            node_id=node.node_id,
            details={
                "frame_type": frame.frame_type.name,
                "sequence_number": frame.sequence_number,
                "payload_length": frame.payload_length,
                **decision.public(),
            },
        )
        destination = await self._registry.by_mac(frame.destination_mac)
        fault_source = node.node_id
        fault_destination = destination.node_id if destination else None
        confirmed_type = None
        if frame.frame_type is FrameType.ACK:
            ack_payload = decode_ack_payload(frame.payload)
            confirmed_type = ack_payload.acknowledged_frame_type
            original = await self._registry.get(ack_payload.session_id)
            fault_source, fault_destination = original.node_id, node.node_id
        if self._faults.is_paused(fault_source, fault_destination):
            self.metrics.dropped_frames += 1
            self._events.emit("LINK_PAUSED", "logical link is paused")
            return decision
        fault = self._faults.match(
            frame.frame_type, fault_source, fault_destination, confirmed_type
        )
        if fault is not None:
            if fault.fault_type is FaultType.CORRUPT_FRAME:
                if frame.payload_length == 0:
                    self._events.emit("FAULT_FRAME_DROPPED", "cannot corrupt empty payload")
                    return decision
                corrupted = bytearray(raw)
                offset = 24 + (20 if frame.frame_type is FrameType.FILE_CHUNK else 0)
                if offset >= len(corrupted) - 4:
                    self._events.emit("FAULT_FRAME_DROPPED", "cannot corrupt empty payload data")
                    return decision
                corrupted[offset] ^= 1
                self._events.emit(
                    "FAULT_FRAME_CORRUPTED",
                    "payload bit flipped without recalculating CRC",
                    details={"offset": offset, "bit": 0, "rule_id": str(fault.rule_id)},
                )
                await self._deliver(session_id, bytes(corrupted), decision)
                return decision
            self.metrics.dropped_frames += 1
            category = (
                "FAULT_ACK_DROPPED"
                if fault.fault_type is FaultType.DROP_ACK
                else "FAULT_FRAME_DROPPED"
            )
            self._events.emit(
                category, "one-shot fault consumed", details={"rule_id": str(fault.rule_id)}
            )
            return decision
        await self._deliver(session_id, raw, decision)
        return decision

    async def _deliver(
        self, origin_session: UUID, raw: bytes, decision: ForwardingDecision
    ) -> None:
        if decision.action is ForwardAction.FILTER:
            self.metrics.filtered_frames += 1
            self._events.emit("FRAME_FILTERED", decision.reason, details=decision.public())
            return
        if decision.action is ForwardAction.DROP:
            self.metrics.dropped_frames += 1
            category = "VLAN_DROP" if "another VLAN" in decision.reason else "FRAME_FILTERED"
            if category == "VLAN_DROP":
                self.metrics.vlan_drops += 1
            self._events.emit(category, decision.reason, details=decision.public())
            return
        envelope = encode_envelope(ForwardingEnvelope(origin_session, raw))
        delivered = 0
        origin_node = await self._registry.get(origin_session)
        for port in decision.egress_ports:
            target = await self._registry.get(port)
            condition = self._conditions.match(origin_node.node_id, target.node_id)
            if self._conditions.packet_lost(condition):
                self._events.emit("PACKET_LOSS_DROP", "delivery lost by network condition")
                continue
            payload = self._conditions.corrupt_payload(envelope, condition)
            delay = self._conditions.delay_seconds(condition)

            async def validate(
                port=port,
                vlan=decision.vlan_id,
                source=origin_session,
                source_node_id=origin_node.node_id,
                destination_node_id=target.node_id,
            ):
                try:
                    source_current = await self._registry.get(source)
                    current = await self._registry.get(port)
                    if source_current.node_id != source_node_id:
                        return False
                    if current.node_id != destination_node_id or current.vlan_id != vlan:
                        return False
                    return not self._faults.is_paused(source_node_id, destination_node_id)
                except UnknownSessionError:
                    return False

            scheduled = ScheduledDelivery(
                monotonic() + delay,
                self._scheduler.next_ordinal(),
                origin_session,
                port,
                payload,
                validate,
                lambda data, port=port: self._connections.send_binary(port, data),
            )
            if not await self._scheduler.schedule(scheduled):
                self._events.emit("SCHEDULER_OVERFLOW", "delivery queue is full")
            else:
                delivered += 1
        if decision.action is ForwardAction.FORWARD:
            self.metrics.frames_forwarded += delivered
            category, message = "FRAME_FORWARDED", "known unicast frame forwarded"
        else:
            self.metrics.flooded_frames += 1
            self.metrics.flood_copies += delivered
            category, message = "FRAME_FLOODED", "unknown unicast frame flooded"
        self._events.emit(
            category,
            message,
            details={**decision.public(), "delivered_copies": delivered},
        )
