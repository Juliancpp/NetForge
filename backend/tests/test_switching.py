from uuid import uuid4

import pytest
from netforge.protocol import FrameType, Hello, NFPFrame, mac_to_bytes
from netforge.server.forwarding import ForwardAction
from netforge.server.mac_table import MacTable
from netforge.server.registry import NodeRegistry
from netforge.server.switching import SwitchingEngine


async def register(registry: NodeRegistry, node_id: str, mac: str):
    return await registry.register(
        Hello(
            request_id=uuid4(),
            protocol_version=1,
            node_id=node_id,
            virtual_mac=mac,
        ),
        None,
    )


def frame(source: str, destination: str, vlan_id: int = 10) -> NFPFrame:
    return NFPFrame(
        destination_mac=mac_to_bytes(destination),
        source_mac=mac_to_bytes(source),
        vlan_id=vlan_id,
        sequence_number=1,
        payload=b"switch",
        frame_type=FrameType.DATA,
    )


@pytest.mark.asyncio
async def test_unknown_unicast_floods_same_vlan_except_ingress() -> None:
    registry = NodeRegistry(10)
    table = MacTable()
    switch = SwitchingEngine(registry, table)
    node_a = await register(registry, "node-a", "02:00:00:00:00:01")
    node_b = await register(registry, "node-b", "02:00:00:00:00:02")
    node_c = await register(registry, "node-c", "02:00:00:00:00:03")
    decision = await switch.decide(
        node_a.session_id,
        frame("02:00:00:00:00:01", "02:00:00:00:00:02"),
        {node_a.session_id, node_b.session_id, node_c.session_id},
    )
    assert decision.action is ForwardAction.FLOOD
    assert set(decision.egress_ports) == {node_b.session_id, node_c.session_id}
    assert await table.lookup(10, node_a.virtual_mac) is not None


@pytest.mark.asyncio
async def test_known_unicast_filters_ingress_and_drops_cross_vlan() -> None:
    registry = NodeRegistry(10)
    table = MacTable()
    switch = SwitchingEngine(registry, table)
    node_a = await register(registry, "node-a", "02:00:00:00:00:01")
    node_b = await register(registry, "node-b", "02:00:00:00:00:02")
    await table.learn(10, node_b.virtual_mac, node_b.node_id, node_b.session_id, node_b.session_id)
    known = await switch.decide(
        node_a.session_id,
        frame("02:00:00:00:00:01", "02:00:00:00:00:02"),
        {node_a.session_id, node_b.session_id},
    )
    assert known.action is ForwardAction.FORWARD
    assert known.egress_ports == (node_b.session_id,)
    looped = await switch.decide(
        node_a.session_id,
        frame("02:00:00:00:00:01", "02:00:00:00:00:01"),
        {node_a.session_id, node_b.session_id},
    )
    assert looped.action is ForwardAction.FILTER
    await registry.assign_vlan("node-b", 20)
    isolated = await switch.decide(
        node_a.session_id,
        frame("02:00:00:00:00:01", "02:00:00:00:00:02"),
        {node_a.session_id, node_b.session_id},
    )
    assert isolated.action is ForwardAction.DROP
    assert "another VLAN" in isolated.reason
