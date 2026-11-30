from uuid import uuid4

import pytest
from netforge.server.mac_table import MacTable


@pytest.mark.asyncio
async def test_mac_table_learns_refreshes_and_ages_entries() -> None:
    now = [10.0]
    table = MacTable(clock=lambda: now[0])
    session = uuid4()
    entry, learned = await table.learn(10, b"\x02\0\0\0\0\x01", "node-a", session, session)
    assert learned is True
    assert entry.last_seen_monotonic == 10.0
    now[0] = 20.0
    refreshed, learned = await table.learn(10, b"\x02\0\0\0\0\x01", "node-a", session, session)
    assert learned is False
    assert refreshed.learned_monotonic == 10.0
    assert refreshed.last_seen_monotonic == 20.0
    assert await table.lookup(20, refreshed.mac) is None
    now[0] = 321.0
    assert await table.age_out(300) == [refreshed]
    assert await table.snapshot() == []


@pytest.mark.asyncio
async def test_mac_table_cleans_by_session_vlan_and_clear() -> None:
    table = MacTable()
    first, _ = await table.learn(10, b"\x02\0\0\0\0\x01", "a", uuid4(), uuid4())
    second, _ = await table.learn(20, b"\x02\0\0\0\0\x02", "b", uuid4(), uuid4())
    assert await table.remove_by_vlan(20) == [second]
    assert await table.remove_by_session(first.session_id) == [first]
    assert await table.snapshot() == []
