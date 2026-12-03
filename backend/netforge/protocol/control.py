"""Validated JSON control-plane models for text WebSocket messages."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from .addressing import mac_to_bytes, mac_to_text, validate_source_mac
from .constants import MAX_VLAN_ID, MIN_VLAN_ID, VERSION
from .exceptions import ControlValidationError

NodeId = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")]


class ControlBase(BaseModel):
    """Fields every UTF-8 JSON control message carries."""

    model_config = ConfigDict(extra="ignore")

    type: str
    request_id: UUID
    protocol_version: int

    @field_validator("protocol_version")
    @classmethod
    def validate_protocol_version(cls, value: int) -> int:
        if value != VERSION:
            raise ValueError(f"protocol_version must be {VERSION}")
        return value


class Hello(ControlBase):
    type: Literal["HELLO"] = "HELLO"
    node_id: NodeId
    virtual_mac: str
    client_type: Annotated[
        Literal["native", "browser", "unknown"] | None,
        Field(default=None, exclude_if=lambda value: value is None),
    ]
    admission_ticket: Annotated[
        str | None,
        Field(
            default=None,
            min_length=32,
            max_length=256,
            exclude_if=lambda value: value is None,
        ),
    ]

    @field_validator("virtual_mac")
    @classmethod
    def validate_virtual_mac(cls, value: str) -> str:
        return mac_to_text(validate_source_mac(mac_to_bytes(value)))


class HelloAck(ControlBase):
    type: Literal["HELLO_ACK"] = "HELLO_ACK"
    session_id: UUID
    node_id: NodeId
    virtual_mac: str
    vlan_id: int = Field(ge=MIN_VLAN_ID, le=MAX_VLAN_ID)
    heartbeat_interval_s: int = Field(ge=1, le=3600)
    offline_timeout_s: int = Field(ge=1, le=86400)

    @field_validator("virtual_mac")
    @classmethod
    def validate_virtual_mac(cls, value: str) -> str:
        return mac_to_text(validate_source_mac(mac_to_bytes(value)))

    @model_validator(mode="after")
    def validate_timeout(self) -> HelloAck:
        if self.offline_timeout_s < self.heartbeat_interval_s:
            raise ValueError("offline_timeout_s must be at least heartbeat_interval_s")
        return self


class Heartbeat(ControlBase):
    type: Literal["HEARTBEAT"] = "HEARTBEAT"
    session_id: UUID
    node_id: NodeId
    sent_monotonic_ms: int = Field(ge=0)


class NodeInfo(BaseModel):
    model_config = ConfigDict(extra="ignore")

    node_id: NodeId
    virtual_mac: str
    vlan_id: int = Field(ge=MIN_VLAN_ID, le=MAX_VLAN_ID)
    state: Literal["online", "offline"]

    @field_validator("virtual_mac")
    @classmethod
    def validate_virtual_mac(cls, value: str) -> str:
        return mac_to_text(validate_source_mac(mac_to_bytes(value)))


class NodeList(ControlBase):
    type: Literal["NODE_LIST"] = "NODE_LIST"
    session_id: UUID
    nodes: list[NodeInfo] = Field(max_length=1024)


class Control(ControlBase):
    type: Literal["CONTROL"] = "CONTROL"
    session_id: UUID
    action: Annotated[str, Field(min_length=1, max_length=64)]
    target: Annotated[str, Field(min_length=1, max_length=128)]
    parameters: dict[str, Any] = Field(default_factory=dict)


class Error(ControlBase):
    type: Literal["ERROR"] = "ERROR"
    code: Annotated[str, Field(min_length=1, max_length=64)]
    message: Annotated[str, Field(min_length=1, max_length=512)]


class AgentMetricSnapshot(BaseModel):
    """Process-cumulative counters and bounded timing statistics."""

    model_config = ConfigDict(extra="forbid")

    original_transmissions: int = Field(ge=0)
    total_attempts: int = Field(ge=0)
    successful_transport_sends: int = Field(ge=0)
    retransmissions: int = Field(ge=0)
    timeouts: int = Field(ge=0)
    acks_sent: int = Field(ge=0)
    acks_received: int = Field(ge=0)
    valid_acks: int = Field(ge=0)
    rejected_acks: int = Field(ge=0)
    duplicate_frames: int = Field(ge=0)
    crc_errors: int = Field(ge=0)
    delivered_transmissions: int = Field(ge=0)
    failed_transmissions: int = Field(ge=0)
    received_application_messages: int = Field(ge=0)
    payload_bytes_transmitted: int = Field(ge=0)
    payload_bytes_received: int = Field(ge=0)
    nfp_bytes_transmitted: int = Field(ge=0)
    nfp_bytes_received: int = Field(ge=0)
    rtt_sample_count: int = Field(ge=0)
    last_rtt_ms: float | None = Field(default=None, ge=0)
    average_rtt_ms: float | None = Field(default=None, ge=0)
    minimum_rtt_ms: float | None = Field(default=None, ge=0)
    maximum_rtt_ms: float | None = Field(default=None, ge=0)
    last_delivery_duration_ms: float | None = Field(default=None, ge=0)
    average_delivery_duration_ms: float | None = Field(default=None, ge=0)


class TransmissionTelemetry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    transmission_id: UUID
    origin_session_id: UUID
    source_mac: Annotated[str, Field(min_length=17, max_length=17)]
    destination_mac: Annotated[str, Field(min_length=17, max_length=17)]
    vlan_id: int = Field(ge=MIN_VLAN_ID, le=MAX_VLAN_ID)
    sequence_number: int = Field(ge=0, le=0xFFFFFFFF)
    frame_type: Literal["DATA", "FILE_START", "FILE_CHUNK", "FILE_END"]
    state: Literal["delivered", "failed"]
    attempt_count: int = Field(ge=1)
    retry_count: int = Field(ge=0)
    rtt_ms: float | None = Field(default=None, ge=0)
    delivery_duration_ms: float | None = Field(default=None, ge=0)
    failure_reason: Annotated[str | None, Field(default=None, max_length=512)]


class TransferTelemetry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    transfer_id: UUID
    direction: Literal["incoming", "outgoing"]
    source_node: NodeId | None = None
    source_mac: Annotated[str, Field(min_length=17, max_length=17)]
    destination_node: NodeId | None = None
    destination_mac: Annotated[str, Field(min_length=17, max_length=17)]
    vlan_id: int = Field(ge=MIN_VLAN_ID, le=MAX_VLAN_ID)
    session_id: UUID
    total_bytes: int = Field(ge=0)
    confirmed_bytes: int = Field(ge=0)
    total_chunks: int = Field(ge=0)
    completed_chunks: int = Field(ge=0)
    status: Literal[
        "PENDING", "STARTING", "TRANSFERRING", "VERIFYING", "COMPLETED", "FAILED", "CANCELLED"
    ]
    retransmissions: int | None = Field(default=None, ge=0)
    duration_ms: float | None = Field(default=None, ge=0)
    goodput_bytes_per_second: float | None = Field(default=None, ge=0)
    nfp_bytes_per_second: float | None = Field(default=None, ge=0)
    integrity_verified: bool | None = None
    failure_reason: Annotated[str | None, Field(default=None, max_length=512)]


class Telemetry(ControlBase):
    """Strict, bounded Agent report correlated to its registered socket session."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["TELEMETRY"] = "TELEMETRY"
    schema_version: Literal[1] = 1
    session_id: UUID
    process_instance_id: UUID
    report_sequence: int = Field(ge=0, le=0xFFFFFFFFFFFFFFFF)
    measurement_timestamp: datetime
    metrics: AgentMetricSnapshot
    transmissions: list[TransmissionTelemetry] = Field(default_factory=list, max_length=64)
    transfers: list[TransferTelemetry] = Field(default_factory=list, max_length=64)

    @field_validator("measurement_timestamp")
    @classmethod
    def require_aware_timestamp(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("measurement_timestamp must include a UTC offset")
        return value


type ControlMessage = Hello | HelloAck | Heartbeat | NodeList | Control | Error | Telemetry

_CONTROL_MODELS: dict[str, type[ControlMessage]] = {
    "HELLO": Hello,
    "HELLO_ACK": HelloAck,
    "HEARTBEAT": Heartbeat,
    "NODE_LIST": NodeList,
    "CONTROL": Control,
    "ERROR": Error,
    "TELEMETRY": Telemetry,
}


def encode_control(message: ControlMessage) -> str:
    """Encode a validated control model for a text WebSocket message."""
    if not isinstance(message, tuple(_CONTROL_MODELS.values())):
        raise TypeError("encode_control expects a NetForge control message")
    return json.dumps(message.model_dump(mode="json"), separators=(",", ":"), sort_keys=True)


def decode_control(raw: str) -> ControlMessage:
    """Decode a text JSON message and reject binary, malformed, and unknown inputs."""
    if not isinstance(raw, str):
        raise ControlValidationError("control messages must be WebSocket text, not binary")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ControlValidationError("control message is not valid JSON") from exc
    if not isinstance(data, dict):
        raise ControlValidationError("control message must be a JSON object")
    message_type = data.get("type")
    model = _CONTROL_MODELS.get(message_type)
    if model is None:
        raise ControlValidationError(f"unknown control message type: {message_type!r}")
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        raise ControlValidationError(str(exc)) from exc
