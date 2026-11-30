import struct

import pytest
from netforge.protocol import (
    CRCMismatchError,
    FrameFormatError,
    FrameType,
    FrameValidationError,
    NFPFrame,
    decode_frame,
    encode_frame,
)
from netforge.protocol.constants import HEADER_SIZE, MAX_FRAME_SIZE, MIN_FRAME_SIZE
from netforge.protocol.crc import crc32, pack_crc32

DESTINATION = bytes.fromhex("024e46000002")
SOURCE = bytes.fromhex("024e46000001")


def make_frame(**overrides: object) -> NFPFrame:
    fields: dict[str, object] = {
        "destination_mac": DESTINATION,
        "source_mac": SOURCE,
        "vlan_id": 10,
        "sequence_number": 42,
        "payload": b"HELLO",
        "frame_type": FrameType.DATA,
    }
    fields.update(overrides)
    return NFPFrame(**fields)  # type: ignore[arg-type]


def test_documented_frame_hexadecimal_and_round_trip() -> None:
    raw = encode_frame(make_frame())
    assert raw.hex() == "4e460101024e46000002024e46000001000a0000002a000548454c4c4f300d7627"
    assert decode_frame(raw) == make_frame()
    assert len(raw) == 33


def test_binary_and_multibyte_utf8_payloads_round_trip() -> None:
    for payload in [bytes(range(256)), "Ñandú 网络".encode()]:
        frame = make_frame(payload=payload)
        assert decode_frame(encode_frame(frame)).payload == payload


def test_maximum_payload_and_exact_wire_sizes() -> None:
    raw = encode_frame(make_frame(payload=b"x" * 1500))
    assert HEADER_SIZE == 24
    assert len(raw) == MAX_FRAME_SIZE == 1528
    assert MIN_FRAME_SIZE == 28
    assert decode_frame(raw).payload == b"x" * 1500


def test_payload_over_limit_is_rejected() -> None:
    with pytest.raises(FrameValidationError):
        make_frame(payload=b"x" * 1501)


@pytest.mark.parametrize("sequence", [0, 0xFFFFFFFF])
def test_sequence_limits_are_valid(sequence: int) -> None:
    assert (
        decode_frame(encode_frame(make_frame(sequence_number=sequence))).sequence_number == sequence
    )


@pytest.mark.parametrize("sequence", [-1, 0x100000000])
def test_sequence_outside_unsigned_32_bit_range_is_rejected(sequence: int) -> None:
    with pytest.raises(FrameValidationError):
        make_frame(sequence_number=sequence)


def test_header_uses_network_byte_order() -> None:
    raw = encode_frame(make_frame(vlan_id=0x0102, sequence_number=0x01020304, payload=b""))
    assert raw[16:18] == b"\x01\x02"
    assert raw[18:22] == b"\x01\x02\x03\x04"


@pytest.mark.parametrize(
    ("mutate", "error"),
    [
        (lambda raw: raw.__setitem__(0, 0), FrameFormatError),
        (lambda raw: raw.__setitem__(2, 2), FrameFormatError),
        (lambda raw: raw.__setitem__(3, 0x7F), FrameFormatError),
    ],
)
def test_magic_version_and_type_are_validated(mutate: object, error: type[Exception]) -> None:
    raw = bytearray(encode_frame(make_frame()))
    mutate(raw)  # type: ignore[operator]
    with pytest.raises(error):
        decode_frame(bytes(raw))


def test_invalid_vlan_is_rejected_from_model() -> None:
    with pytest.raises(FrameValidationError):
        make_frame(vlan_id=0)


def test_invalid_vlan_is_rejected_by_decoder_after_crc_validation() -> None:
    raw = bytearray(encode_frame(make_frame(payload=b"")))
    raw[16:18] = b"\x00\x00"
    raw[-4:] = pack_crc32(crc32(bytes(raw[:-4])))
    with pytest.raises(FrameValidationError):
        decode_frame(bytes(raw))


def test_truncated_extra_and_length_mismatch_frames_are_rejected() -> None:
    raw = encode_frame(make_frame())
    with pytest.raises(FrameFormatError):
        decode_frame(raw[:-1])
    with pytest.raises(FrameFormatError):
        decode_frame(raw + b"\x00")
    malformed = bytearray(raw)
    malformed[22:24] = struct.pack("!H", 4)
    with pytest.raises(FrameFormatError):
        decode_frame(bytes(malformed))


def test_invalid_crc_is_rejected() -> None:
    raw = bytearray(encode_frame(make_frame()))
    raw[-1] ^= 0x01
    with pytest.raises(CRCMismatchError):
        decode_frame(bytes(raw))
