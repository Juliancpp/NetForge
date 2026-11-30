import pytest
from netforge.agent.messaging import build_data_frame, inspect_frame
from netforge.agent.models import FrameDirection, TransmissionStatus
from netforge.protocol import FrameType


def test_data_message_uses_utf8_bytes_and_nfp_serialization() -> None:
    frame, raw = build_data_frame(
        source_mac="02:00:00:00:00:01",
        destination_mac="02:00:00:00:00:02",
        vlan_id=10,
        sequence_number=7,
        text="Ñandú 网络",
        maximum_payload=1500,
    )
    assert frame.frame_type is FrameType.DATA
    assert frame.payload == "Ñandú 网络".encode()
    record = inspect_frame(raw, frame, FrameDirection.SENT, TransmissionStatus.CREATED)
    assert record.payload_length == len(frame.payload)
    assert record.hexadecimal == raw.hex()


def test_message_limit_is_checked_in_utf8_bytes() -> None:
    with pytest.raises(ValueError):
        build_data_frame(
            source_mac="02:00:00:00:00:01",
            destination_mac="02:00:00:00:00:02",
            vlan_id=10,
            sequence_number=0,
            text="ñ" * 751,
            maximum_payload=1500,
        )
