import json
from uuid import UUID

import pytest
from netforge.protocol import (
    Control,
    ControlValidationError,
    Error,
    Heartbeat,
    Hello,
    HelloAck,
    NodeInfo,
    NodeList,
    decode_control,
    encode_control,
)

REQUEST = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
SESSION = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
MAC = "02:00:00:00:00:01"


@pytest.mark.parametrize(
    "message",
    [
        Hello(request_id=REQUEST, protocol_version=1, node_id="node-a", virtual_mac=MAC),
        HelloAck(
            request_id=REQUEST,
            protocol_version=1,
            session_id=SESSION,
            node_id="node-a",
            virtual_mac=MAC,
            vlan_id=10,
            heartbeat_interval_s=5,
            offline_timeout_s=15,
        ),
        Heartbeat(
            request_id=REQUEST,
            protocol_version=1,
            session_id=SESSION,
            node_id="node-a",
            sent_monotonic_ms=12,
        ),
        NodeList(
            request_id=REQUEST,
            protocol_version=1,
            session_id=SESSION,
            nodes=[NodeInfo(node_id="node-a", virtual_mac=MAC, vlan_id=10, state="online")],
        ),
        Control(
            request_id=REQUEST,
            protocol_version=1,
            session_id=SESSION,
            action="pause_link",
            target="node-a",
        ),
        Error(request_id=REQUEST, protocol_version=1, code="INVALID_FRAME", message="bad CRC"),
    ],
)
def test_valid_control_messages_round_trip(message: object) -> None:
    assert decode_control(encode_control(message)) == message  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "data",
    [
        {"type": "HELLO", "protocol_version": 1, "node_id": "node-a", "virtual_mac": MAC},
        {
            "type": "HELLO",
            "request_id": str(REQUEST),
            "protocol_version": 2,
            "node_id": "node-a",
            "virtual_mac": MAC,
        },
        {
            "type": "HELLO",
            "request_id": str(REQUEST),
            "protocol_version": 1,
            "node_id": "node-a",
            "virtual_mac": "FF:FF:FF:FF:FF:FF",
        },
        {
            "type": "HELLO_ACK",
            "request_id": str(REQUEST),
            "protocol_version": 1,
            "session_id": str(SESSION),
            "node_id": "node-a",
            "virtual_mac": MAC,
            "vlan_id": 0,
            "heartbeat_interval_s": 5,
            "offline_timeout_s": 15,
        },
    ],
)
def test_required_or_out_of_range_control_fields_are_rejected(data: dict[str, object]) -> None:
    with pytest.raises(ControlValidationError):
        decode_control(json.dumps(data))


@pytest.mark.parametrize("raw", ["{", "[]", '{"type":"UNKNOWN"}', b"{}"])
def test_invalid_json_unknown_type_and_binary_control_are_rejected(raw: object) -> None:
    with pytest.raises(ControlValidationError):
        decode_control(raw)  # type: ignore[arg-type]
