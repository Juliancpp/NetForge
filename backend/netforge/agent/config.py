"""Typed configuration for one independently runnable NetForge Agent."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class AgentConfig:
    server_url: str = "ws://127.0.0.1:8000/ws"
    local_api_host: str = "127.0.0.1"
    local_api_port: int = 8001
    data_dir: Path = Path(".netforge-agent")
    heartbeat_interval_s: float = 5.0
    connection_timeout_s: float = 5.0
    registration_timeout_s: float = 5.0
    reconnect_initial_delay_s: float = 1.0
    reconnect_max_delay_s: float = 15.0
    maximum_message_payload: int = 1500
    event_buffer_size: int = 1000
    frame_history_size: int = 500
    ack_timeout_s: float = 1.0
    max_retransmissions: int = 3
    admission_ticket: str | None = None
    cors_origins: tuple[str, ...] = (
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:5174",
        "http://localhost:5174",
    )

    max_transfer_bytes: int = 10 * 1024 * 1024
    receive_idle_timeout_s: float | None = None
    max_incoming_transfers: int = 4
    max_received_bytes: int = 128 * 1024 * 1024
    transfer_history_size: int = 128
    telemetry_interval_s: float = 1.0
    telemetry_transmission_limit: int = 64
    telemetry_transfer_limit: int = 64
    persistence_enabled: bool = True
    persistence_path: Path | None = None
    persistence_queue_capacity: int = 1024
    persistence_batch_size: int = 64
    persistence_flush_timeout_s: float = 5.0
    persistence_busy_timeout_ms: int = 5000
    persistence_write_delay_s: float = 0
    persistence_retention_days: int = 30
    persistence_transmission_limit: int = 10000
    persistence_transfer_limit: int = 10000

    def __post_init__(self) -> None:
        if self.receive_idle_timeout_s is not None and not 0 < self.receive_idle_timeout_s < float(
            "inf"
        ):
            raise ValueError("receive idle timeout must be finite and positive")
        if (
            min(
                self.max_transfer_bytes,
                self.transfer_history_size,
                self.max_received_bytes,
                self.max_incoming_transfers,
            )
            < 1
        ):
            raise ValueError("transfer limits must be positive")
        if not self.server_url.startswith(("ws://", "wss://")):
            raise ValueError("server_url must use ws:// or wss://")
        if not 1 <= self.local_api_port <= 65535:
            raise ValueError("local_api_port must be between 1 and 65535")
        if (
            min(
                self.heartbeat_interval_s,
                self.connection_timeout_s,
                self.registration_timeout_s,
            )
            <= 0
        ):
            raise ValueError("timeouts and heartbeat interval must be positive")
        if not 0 < self.reconnect_initial_delay_s <= self.reconnect_max_delay_s:
            raise ValueError("reconnect delays must be positive and bounded")
        if not 1 <= self.maximum_message_payload <= 1500:
            raise ValueError("maximum_message_payload must be between 1 and 1500")
        if min(self.event_buffer_size, self.frame_history_size) < 1:
            raise ValueError("event and frame history sizes must be positive")
        if self.ack_timeout_s <= 0 or self.max_retransmissions < 0:
            raise ValueError("ARQ timeout must be positive and retransmissions non-negative")
        if self.admission_ticket is not None and not 32 <= len(self.admission_ticket) <= 256:
            raise ValueError("admission_ticket must contain 32-256 characters")
        if (
            self.telemetry_interval_s <= 0
            or not 1 <= self.telemetry_transmission_limit <= 64
            or not 1 <= self.telemetry_transfer_limit <= 64
        ):
            raise ValueError("telemetry limits and interval are invalid")
        if (
            min(
                self.persistence_queue_capacity,
                self.persistence_batch_size,
                self.persistence_busy_timeout_ms,
                self.persistence_retention_days,
                self.persistence_transmission_limit,
                self.persistence_transfer_limit,
            )
            < 1
            or self.persistence_flush_timeout_s <= 0
            or self.persistence_write_delay_s < 0
        ):
            raise ValueError("persistence limits are invalid")
