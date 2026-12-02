"""Short-lived, identity-bound admission tickets for controlled classrooms."""

from __future__ import annotations

import asyncio
import hmac
import secrets
from collections import defaultdict, deque
from dataclasses import dataclass
from time import monotonic

from netforge.protocol.addressing import mac_to_bytes, mac_to_text, validate_source_mac

from .config import ServerConfig


class ClassroomAdmissionError(ValueError):
    """A participant cannot be admitted under the active classroom policy."""

    def __init__(self, message: str, *, status_code: int = 403) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True, slots=True)
class AdmissionTicket:
    value: str
    node_id: str
    virtual_mac: str
    expires_at: float


class ClassroomAdmission:
    def __init__(self, config: ServerConfig) -> None:
        self.config = config
        self._tickets: dict[str, AdmissionTicket] = {}
        self._attempts: dict[str, deque[float]] = defaultdict(deque)
        self._lock = asyncio.Lock()

    def public(self) -> dict[str, object]:
        return {
            "enabled": self.config.classroom_enabled,
            "name": self.config.classroom_name,
            "admission_required": self.config.classroom_require_admission,
            "max_sessions": self.config.classroom_max_sessions,
            "ticket_ttl_seconds": self.config.classroom_ticket_ttl_s,
        }

    async def issue(
        self,
        *,
        remote_ip: str,
        node_id: str,
        virtual_mac: str,
        code: str | None,
        online_sessions: int | None = None,
    ) -> AdmissionTicket:
        if not self.config.classroom_enabled:
            raise ClassroomAdmissionError("classroom participation is disabled")
        normalized_mac = mac_to_text(validate_source_mac(mac_to_bytes(virtual_mac)))
        now = monotonic()
        async with self._lock:
            self._prune(now)
            attempts = self._attempts[remote_ip]
            while attempts and attempts[0] <= now - 60:
                attempts.popleft()
            if len(attempts) >= self.config.classroom_admission_attempts_per_minute:
                raise ClassroomAdmissionError(
                    "too many admission attempts; try again later", status_code=429
                )
            attempts.append(now)
            expected = self.config.classroom_admission_code or ""
            if self.config.classroom_require_admission and not hmac.compare_digest(
                code or "", expected
            ):
                raise ClassroomAdmissionError("invalid classroom admission code")
            if (
                online_sessions is not None
                and online_sessions >= self.config.classroom_max_sessions
            ):
                raise ClassroomAdmissionError(
                    "maximum concurrent session limit reached", status_code=409
                )
            if len(self._tickets) >= self.config.classroom_pending_ticket_limit:
                raise ClassroomAdmissionError(
                    "classroom admission queue is full", status_code=429
                )
            value = secrets.token_urlsafe(32)
            ticket = AdmissionTicket(
                value=value,
                node_id=node_id,
                virtual_mac=normalized_mac,
                expires_at=now + self.config.classroom_ticket_ttl_s,
            )
            self._tickets[value] = ticket
            return ticket

    async def consume(self, value: str | None, node_id: str, virtual_mac: str) -> None:
        if not self.config.classroom_enabled or not self.config.classroom_require_admission:
            return
        if not value:
            raise ClassroomAdmissionError("an admission ticket is required")
        now = monotonic()
        async with self._lock:
            self._prune(now)
            ticket = self._tickets.get(value)
            if ticket is None:
                raise ClassroomAdmissionError("admission ticket is invalid or expired")
            normalized_mac = mac_to_text(validate_source_mac(mac_to_bytes(virtual_mac)))
            if ticket.node_id != node_id or ticket.virtual_mac != normalized_mac:
                raise ClassroomAdmissionError("admission ticket identity does not match HELLO")
            self._tickets.pop(value, None)

    def _prune(self, now: float) -> None:
        self._tickets = {
            value: ticket
            for value, ticket in self._tickets.items()
            if ticket.expires_at > now
        }
        for remote_ip, attempts in list(self._attempts.items()):
            while attempts and attempts[0] <= now - 60:
                attempts.popleft()
            if not attempts:
                self._attempts.pop(remote_ip, None)
