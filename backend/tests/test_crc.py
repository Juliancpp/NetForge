import pytest
from netforge.protocol import (
    CRCMismatchError,
    FrameType,
    NFPFrame,
    crc32,
    decode_frame,
    encode_frame,
)

DESTINATION = bytes.fromhex("024e46000002")
SOURCE = bytes.fromhex("024e46000001")


def test_standard_crc32_vector() -> None:
    assert crc32(b"123456789") == 0xCBF43926


def test_documented_nfp_crc_vector() -> None:
    protected = bytes.fromhex("4e460101024e46000002024e46000001000a0000002a000548454c4c4f")
    assert crc32(protected) == 0x300D7627


def test_empty_payload_round_trip() -> None:
    frame = NFPFrame(DESTINATION, SOURCE, 10, 0, b"")
    assert decode_frame(encode_frame(frame)) == frame


@pytest.mark.parametrize("offset,mask", [(24, 0x01), (24, 0x80), (24, 0x05), (26, 0xA0)])
def test_post_crc_bit_corruption_is_detected(offset: int, mask: int) -> None:
    raw = bytearray(
        encode_frame(NFPFrame(DESTINATION, SOURCE, 10, 7, b"integrity", FrameType.DATA))
    )
    raw[offset] ^= mask
    with pytest.raises(CRCMismatchError):
        decode_frame(bytes(raw))
