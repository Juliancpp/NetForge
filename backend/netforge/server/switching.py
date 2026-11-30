"""Pure logical switching decisions over registered WebSocket ports."""

from __future__ import annotations

from uuid import UUID

from netforge.protocol import NFPFrame

from .forwarding import ForwardAction, ForwardingDecision
from .mac_table import MacTable
from .registry import NodeRegistry, UnknownSessionError


class SwitchingEngine:
    def __init__(self, registry: NodeRegistry, mac_table: MacTable) -> None:
        self._registry = registry
        self._mac_table = mac_table

    async def decide(
        self, ingress_session: UUID, frame: NFPFrame, ports: set[UUID]
    ) -> ForwardingDecision:
        node = await self._registry.get(ingress_session)
        if frame.source_mac != node.virtual_mac or frame.vlan_id != node.vlan_id:
            return ForwardingDecision(
                ForwardAction.DROP,
                "source MAC or VLAN does not match ingress session",
                ingress_session,
                (),
                frame.vlan_id,
                frame.source_mac,
                frame.destination_mac,
                frame.sequence_number,
            )
        entry, learned = await self._mac_table.learn(
            node.vlan_id, frame.source_mac, node.node_id, node.session_id, ingress_session
        )
        known = await self._mac_table.lookup(node.vlan_id, frame.destination_mac)
        if known is not None:
            try:
                destination = await self._registry.get(known.session_id)
            except UnknownSessionError:
                await self._mac_table.remove(node.vlan_id, frame.destination_mac)
            else:
                if destination.vlan_id == node.vlan_id and known.port_id in ports:
                    if known.port_id == ingress_session:
                        return ForwardingDecision(
                            ForwardAction.FILTER,
                            "known destination is ingress port",
                            ingress_session,
                            (),
                            node.vlan_id,
                            frame.source_mac,
                            frame.destination_mac,
                            frame.sequence_number,
                        )
                    return ForwardingDecision(
                        ForwardAction.FORWARD,
                        "known unicast destination",
                        ingress_session,
                        (known.port_id,),
                        node.vlan_id,
                        frame.source_mac,
                        frame.destination_mac,
                        frame.sequence_number,
                    )
                await self._mac_table.remove(node.vlan_id, frame.destination_mac)
        registered_destination = await self._registry.by_mac(frame.destination_mac)
        if registered_destination is not None and registered_destination.vlan_id != node.vlan_id:
            return ForwardingDecision(
                ForwardAction.DROP,
                "destination is registered in another VLAN",
                ingress_session,
                (),
                node.vlan_id,
                frame.source_mac,
                frame.destination_mac,
                frame.sequence_number,
            )
        members = await self._registry.nodes_in_vlan(node.vlan_id)
        egress = tuple(
            member.session_id
            for member in members
            if member.session_id in ports and member.session_id != ingress_session
        )
        return ForwardingDecision(
            ForwardAction.FLOOD,
            "unknown unicast destination" if learned or entry else "unknown unicast destination",
            ingress_session,
            egress,
            node.vlan_id,
            frame.source_mac,
            frame.destination_mac,
            frame.sequence_number,
        )
