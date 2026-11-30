"""Bounded, observable event history for REST and future subscribers."""

from __future__ import annotations

from collections import deque
from time import monotonic
from uuid import UUID

from .models import ServerEvent


class EventBus:
    def __init__(self, history_limit: int, observer=None) -> None:
        self._events: deque[ServerEvent] = deque(maxlen=history_limit)
        self._sequence = 0
        self.observer = observer

    def emit(
        self,
        category: str,
        message: str,
        *,
        session_id: UUID | None = None,
        node_id: str | None = None,
        details: dict[str, object] | None = None,
    ) -> ServerEvent:
        self._sequence += 1
        event = ServerEvent(
            sequence=self._sequence,
            category=category,
            message=message,
            monotonic_time=monotonic(),
            session_id=session_id,
            node_id=node_id,
            details=details,
        )
        self._events.append(event)
        if self.observer is not None:
            self.observer(event)
        return event

    def recent(self) -> list[ServerEvent]:
        return list(self._events)
