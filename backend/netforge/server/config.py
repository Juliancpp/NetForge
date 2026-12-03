"""Configuration values for an in-process NetForge server instance."""

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class ServerConfig:
    default_vlan_id: int = 10
    heartbeat_interval_s: int = 5
    offline_timeout_s: int = 15
    event_history_limit: int = 500
    liveness_sweep_interval_s: float = 1.0
    mac_aging_seconds: float = 300.0
    mac_sweep_interval_s: float = 1.0
    vlan_ids: tuple[int, ...] = (10, 20, 30)
    admin_token: str | None = None
    cors_origins: tuple[str, ...] = ("http://127.0.0.1:5173", "http://localhost:5173")
    telemetry_stale_after_s: float = 3.5
    telemetry_history_limit: int = 1024
    telemetry_max_message_bytes: int = 256 * 1024
    persistence_path: Path | None = None
    persistence_queue_capacity: int = 2048
    persistence_batch_size: int = 64
    persistence_flush_timeout_s: float = 5.0
    persistence_busy_timeout_ms: int = 5000
    persistence_write_delay_s: float = 0
    persistence_retention_days: int = 30
    persistence_event_limit: int = 100000
    persistence_telemetry_limit: int = 50000
    persistence_session_limit: int = 10000
    persistence_transmission_limit: int = 10000
    persistence_transfer_limit: int = 10000
    classroom_enabled: bool = False
    classroom_name: str = "NetForge Classroom"
    classroom_admission_code: str | None = None
    classroom_require_admission: bool = False
    classroom_max_sessions: int = 64
    classroom_ticket_ttl_s: float = 60.0
    classroom_pending_ticket_limit: int = 256
    classroom_admission_attempts_per_minute: int = 20
    classroom_handshake_timeout_s: float = 10.0
    classroom_allowed_origins: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.default_vlan_id not in self.vlan_ids:
            raise ValueError("default VLAN must be in vlan_ids")
        if self.mac_aging_seconds <= 0 or self.mac_sweep_interval_s <= 0:
            raise ValueError("MAC aging values must be positive")
        if (
            self.telemetry_stale_after_s <= 0
            or self.telemetry_history_limit < 1
            or self.telemetry_max_message_bytes < 1024
        ):
            raise ValueError("telemetry limits are invalid")
        if (
            min(
                self.persistence_queue_capacity,
                self.persistence_batch_size,
                self.persistence_busy_timeout_ms,
                self.persistence_retention_days,
                self.persistence_event_limit,
                self.persistence_telemetry_limit,
                self.persistence_session_limit,
                self.persistence_transmission_limit,
                self.persistence_transfer_limit,
            )
            < 1
            or self.persistence_flush_timeout_s <= 0
            or self.persistence_write_delay_s < 0
        ):
            raise ValueError("persistence limits are invalid")
        if not self.classroom_name.strip() or len(self.classroom_name) > 128:
            raise ValueError("classroom_name must contain 1-128 characters")
        if self.classroom_require_admission and not self.classroom_admission_code:
            raise ValueError("classroom admission requires a non-empty code")
        if (
            self.classroom_max_sessions < 1
            or self.classroom_pending_ticket_limit < 1
            or self.classroom_admission_attempts_per_minute < 1
            or self.classroom_ticket_ttl_s <= 0
            or self.classroom_handshake_timeout_s <= 0
        ):
            raise ValueError("classroom limits must be positive")
