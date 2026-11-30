from uuid import uuid4

import pytest
from netforge.protocol import Hello
from netforge.server.registry import DuplicateIdentityError, NodeRegistry, UnknownSessionError


def hello(node_id: str = "node-a", mac: str = "02:00:00:00:00:01") -> Hello:
    return Hello(request_id=uuid4(), protocol_version=1, node_id=node_id, virtual_mac=mac)


@pytest.mark.asyncio
async def test_registry_registers_heartbeats_and_disconnects() -> None:
    registry = NodeRegistry(default_vlan_id=10)
    node = await registry.register(hello(), "127.0.0.1")
    assert node.vlan_id == 10
    assert node.remote_ip == "127.0.0.1"
    refreshed = await registry.heartbeat(node.session_id, "node-a")
    assert refreshed.last_heartbeat_monotonic >= node.last_heartbeat_monotonic
    offline = await registry.disconnect(node.session_id)
    assert offline is not None
    with pytest.raises(UnknownSessionError):
        await registry.get(node.session_id)


@pytest.mark.asyncio
async def test_registry_rejects_duplicate_online_identity_and_accepts_reconnect() -> None:
    registry = NodeRegistry(default_vlan_id=10)
    first = await registry.register(hello(), None)
    with pytest.raises(DuplicateIdentityError):
        await registry.register(hello(), None)
    await registry.disconnect(first.session_id)
    second = await registry.register(hello(), None)
    assert second.session_id != first.session_id


@pytest.mark.asyncio
async def test_registry_expires_stale_nodes() -> None:
    registry = NodeRegistry(default_vlan_id=10)
    node = await registry.register(hello(), None)
    expired = await registry.expire(offline_timeout_s=0)
    assert [item.session_id for item in expired] == [node.session_id]
