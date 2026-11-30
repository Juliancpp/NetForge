"""Bounded event history and non-blocking local event subscribers."""

from __future__ import annotations

import asyncio
from collections import deque
from contextlib import suppress
from time import monotonic

from .models import AgentEvent


class AgentEventBus:
    def __init__(self, history_limit: int) -> None:
        self._history: deque[AgentEvent] = deque(maxlen=history_limit)
        self._subscribers: set[asyncio.Queue[AgentEvent]] = set()
        self._sequence = 0

    def emit(self, category: str, message: str, **details: object) -> AgentEvent:
        self._sequence += 1
        event = AgentEvent(self._sequence, category, message, monotonic(), dict(details))
        self._history.append(event)
        for queue in tuple(self._subscribers):
            if queue.full():
                with suppress(asyncio.QueueEmpty):
                    queue.get_nowait()
            with suppress(asyncio.QueueFull):
                queue.put_nowait(event)
        return event

    def recent(self) -> list[AgentEvent]:
        return list(self._history)

    def subscribe(self) -> asyncio.Queue[AgentEvent]:
        queue: asyncio.Queue[AgentEvent] = asyncio.Queue(maxsize=100)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[AgentEvent]) -> None:
        self._subscribers.discard(queue)
