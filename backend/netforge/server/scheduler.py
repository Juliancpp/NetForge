"""Bounded monotonic delivery scheduler owned by FastAPI lifespan."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from time import monotonic
from uuid import UUID


@dataclass(order=True, slots=True)
class ScheduledDelivery:
    delivery_time: float
    ordinal: int
    origin_session: UUID = field(compare=False)
    destination_session: UUID = field(compare=False)
    payload: bytes = field(compare=False)
    validate: Callable[[], Awaitable[bool]] = field(compare=False)
    send: Callable[[bytes], Awaitable[bool]] = field(compare=False)


class DeliveryScheduler:
    def __init__(self, capacity: int = 1024, max_active: int = 64) -> None:
        if capacity < 1 or max_active < 1:
            raise ValueError("capacity and max_active must be positive")
        self.capacity = capacity
        self.max_active = min(max_active, capacity)
        self._queue: asyncio.PriorityQueue[ScheduledDelivery] = asyncio.PriorityQueue(capacity)
        self._ordinal = 0
        self._task: asyncio.Task[None] | None = None
        self._active: set[asyncio.Task[None]] = set()
        self._capacity_lock = asyncio.Lock()
        self.dropped = 0
        self.completed = 0
        self.cancelled = 0

    async def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run(), name="netforge-delivery-scheduler")

    async def schedule(self, delivery: ScheduledDelivery) -> bool:
        async with self._capacity_lock:
            if self._queue.qsize() + len(self._active) >= self.capacity:
                self.dropped += 1
                return False
            await self._queue.put(delivery)
            return True

    def next_ordinal(self) -> int:
        self._ordinal += 1
        return self._ordinal

    async def _run(self) -> None:
        while True:
            delivery = await self._queue.get()
            try:
                delay = delivery.delivery_time - monotonic()
                if delay > 0:
                    await asyncio.sleep(delay)
                while len(self._active) >= self.max_active:
                    await asyncio.wait(self._active, return_when=asyncio.FIRST_COMPLETED)
                    self._active = {task for task in self._active if not task.done()}
                task = asyncio.create_task(self._execute(delivery))
                self._active.add(task)
                task.add_done_callback(self._active.discard)
            except asyncio.CancelledError:
                self._queue.task_done()
                raise

    async def _execute(self, delivery: ScheduledDelivery) -> None:
        try:
            if await delivery.validate() and await delivery.send(delivery.payload):
                self.completed += 1
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        finally:
            self._queue.task_done()

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        active = tuple(self._active)
        for task in active:
            task.cancel()
        if active:
            await asyncio.gather(*active, return_exceptions=True)
        self._active.clear()
        while not self._queue.empty():
            self._queue.get_nowait()
            self._queue.task_done()
