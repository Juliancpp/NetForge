import asyncio
from time import monotonic
from uuid import uuid4

import pytest
from netforge.server.connections import ConnectionManager
from netforge.server.scheduler import DeliveryScheduler, ScheduledDelivery


def _delivery(payload: bytes, send, validate=None, delay: float = 0.0):
    async def always_valid() -> bool:
        return True

    return ScheduledDelivery(
        monotonic() + delay,
        0,
        uuid4(),
        uuid4(),
        payload,
        validate or always_valid,
        send,
    )


@pytest.mark.asyncio
async def test_slow_delivery_does_not_block_independent_flow() -> None:
    scheduler = DeliveryScheduler(capacity=4, max_active=2)
    slow_started = asyncio.Event()
    release_slow = asyncio.Event()
    fast_done = asyncio.Event()

    async def send(payload: bytes) -> bool:
        if payload == b"slow":
            slow_started.set()
            await release_slow.wait()
        else:
            fast_done.set()
        return True

    await scheduler.start()
    assert await scheduler.schedule(_delivery(b"slow", send))
    assert await scheduler.schedule(_delivery(b"fast", send))
    await asyncio.wait_for(slow_started.wait(), 1)
    await asyncio.wait_for(fast_done.wait(), 1)
    release_slow.set()
    await asyncio.wait_for(scheduler._queue.join(), 1)
    await scheduler.stop()
    assert scheduler.completed == 2


@pytest.mark.asyncio
async def test_scheduler_shutdown_cancels_active_delivery() -> None:
    scheduler = DeliveryScheduler(capacity=2, max_active=1)
    started = asyncio.Event()
    release = asyncio.Event()

    async def send(_: bytes) -> bool:
        started.set()
        await release.wait()
        return True

    await scheduler.start()
    assert await scheduler.schedule(_delivery(b"pending", send))
    await asyncio.wait_for(started.wait(), 1)
    await scheduler.stop()
    assert scheduler.cancelled == 1
    assert not scheduler._active


@pytest.mark.asyncio
async def test_scheduler_revalidates_stale_delivery_before_send() -> None:
    scheduler = DeliveryScheduler(capacity=2)
    sent: list[bytes] = []
    valid = False

    async def validate() -> bool:
        return valid

    async def send(payload: bytes) -> bool:
        sent.append(payload)
        return True

    await scheduler.start()
    assert await scheduler.schedule(_delivery(b"stale", send, validate))
    await asyncio.wait_for(scheduler._queue.join(), 1)
    await scheduler.stop()
    assert sent == []


class _SlowSocket:
    async def send_bytes(self, _: bytes) -> None:
        await asyncio.sleep(10)

    async def send_text(self, _: str) -> None:
        await asyncio.sleep(10)


@pytest.mark.asyncio
async def test_connection_write_timeout_releases_slow_transport() -> None:
    manager = ConnectionManager(write_timeout_s=0.01)
    session = uuid4()
    await manager.bind(session, _SlowSocket())
    assert await manager.send_binary(session, b"x") is False
    assert await manager.send_text(session, "x") is False
