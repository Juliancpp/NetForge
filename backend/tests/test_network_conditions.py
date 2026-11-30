import pytest
from netforge.server.network_conditions import NetworkCondition, NetworkConditions
from netforge.server.scheduler import DeliveryScheduler, ScheduledDelivery


def test_conditions_are_seeded_and_ber_preserves_crc_bytes() -> None:
    conditions = NetworkConditions(seed=7)
    condition = NetworkCondition("x", "a", "b", packet_loss=0, bit_error_rate=1)
    raw = b"header" + b"payload" + b"crc!"
    assert conditions.corrupt_payload(raw, condition)[-4:] == raw[-4:]
    assert conditions.corrupt_payload(raw, NetworkCondition("z", "a", "b")) == raw


def test_jitter_is_bounded_nonnegative_and_seed_reproducible() -> None:
    first = NetworkConditions(seed=42)
    second = NetworkConditions(seed=42)
    condition = NetworkCondition("j", "a", "b", latency_ms=100, jitter_ms=30)
    values_a = [first.delay_seconds(condition) for _ in range(20)]
    values_b = [second.delay_seconds(condition) for _ in range(20)]
    assert values_a == values_b
    assert all(0.07 <= value <= 0.13 for value in values_a)


def test_packet_loss_is_deterministic_and_ber_preserves_envelope_header() -> None:
    first = NetworkConditions(seed=5)
    second = NetworkConditions(seed=5)
    condition = NetworkCondition("b", "a", "b", packet_loss=30, bit_error_rate=1)
    assert [first.packet_lost(condition) for _ in range(10)] == [
        second.packet_lost(condition) for _ in range(10)
    ]
    envelope = b"NE\x01" + b"s" * 16 + b"N" * 24 + b"p" * 4 + b"C" * 4
    corrupted = first.corrupt_payload(envelope, condition)
    assert corrupted[: 19 + 24] == envelope[: 19 + 24]
    assert corrupted[-4:] == envelope[-4:]


def test_conditions_validate_ranges_and_duplicate_policy() -> None:
    conditions = NetworkConditions()
    conditions.put(NetworkCondition("x", "a", "b"))
    with pytest.raises(ValueError):
        conditions.put(NetworkCondition("x", "a", "b"))
    with pytest.raises(ValueError):
        NetworkCondition("bad", "a", "b", latency_ms=5001)


@pytest.mark.asyncio
async def test_scheduler_is_bounded_and_orders_delivery() -> None:
    scheduler = DeliveryScheduler(capacity=1)
    delivered: list[bytes] = []
    from uuid import uuid4

    now = 0.0

    async def valid() -> bool:
        return True

    async def send(payload: bytes) -> bool:
        delivered.append(payload)
        return True

    first = ScheduledDelivery(now, 1, uuid4(), uuid4(), b"a", valid, send)
    second = ScheduledDelivery(now, 2, uuid4(), uuid4(), b"b", valid, send)
    assert await scheduler.schedule(first)
    assert not await scheduler.schedule(second)
    await scheduler.start()
    await scheduler._queue.join()
    await scheduler.stop()
    assert delivered == [b"a"]
