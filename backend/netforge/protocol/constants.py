"""Wire-level constants for NFP v1.0."""

from enum import IntEnum
from struct import calcsize

MAGIC = b"NF"
VERSION = 1
NETWORK_BYTE_ORDER = "!"
HEADER_FORMAT = "!2sBB6s6sHIH"
HEADER_SIZE = 24
CRC_SIZE = 4
MAX_PAYLOAD_SIZE = 1500
MIN_FRAME_SIZE = HEADER_SIZE + CRC_SIZE
MAX_FRAME_SIZE = HEADER_SIZE + MAX_PAYLOAD_SIZE + CRC_SIZE
MIN_VLAN_ID = 1
MAX_VLAN_ID = 4094
MAX_SEQUENCE_NUMBER = 0xFFFFFFFF
MAC_LENGTH = 6
ACK_PAYLOAD_FORMAT = "!16sIB3s"
ACK_PAYLOAD_SIZE = 24


class FrameType(IntEnum):
    """Stable NFP v1.0 binary frame-type assignments."""

    DATA = 0x01
    ACK = 0x02
    FILE_START = 0x03
    FILE_CHUNK = 0x04
    FILE_END = 0x05


assert calcsize(HEADER_FORMAT) == HEADER_SIZE
assert calcsize(ACK_PAYLOAD_FORMAT) == ACK_PAYLOAD_SIZE
