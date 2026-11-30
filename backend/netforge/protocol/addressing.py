"""Pure virtual-MAC helpers; these never inspect operating-system interfaces."""

from __future__ import annotations

import secrets

from .constants import MAC_LENGTH
from .exceptions import AddressValidationError


def mac_to_bytes(value: str) -> bytes:
    """Parse a colon-separated MAC address into exactly six bytes."""
    if not isinstance(value, str):
        raise AddressValidationError("MAC address must be text")
    parts = value.split(":")
    if len(parts) != MAC_LENGTH or any(len(part) != 2 for part in parts):
        raise AddressValidationError("MAC must contain six two-digit hexadecimal octets")
    try:
        result = bytes(int(part, 16) for part in parts)
    except ValueError as exc:
        raise AddressValidationError("MAC contains non-hexadecimal octets") from exc
    if len(result) != MAC_LENGTH:
        raise AddressValidationError("MAC must contain exactly six bytes")
    return result


def mac_to_text(value: bytes) -> str:
    """Return the canonical upper-case colon-separated form of a six-byte MAC."""
    if not isinstance(value, bytes) or len(value) != MAC_LENGTH:
        raise AddressValidationError("MAC must be exactly six bytes")
    return ":".join(f"{octet:02X}" for octet in value)


def is_broadcast(value: bytes) -> bool:
    return isinstance(value, bytes) and value == b"\xff" * MAC_LENGTH


def is_multicast(value: bytes) -> bool:
    return isinstance(value, bytes) and len(value) == MAC_LENGTH and bool(value[0] & 0x01)


def is_unicast(value: bytes) -> bool:
    return isinstance(value, bytes) and len(value) == MAC_LENGTH and not is_multicast(value)


def is_locally_administered(value: bytes) -> bool:
    return isinstance(value, bytes) and len(value) == MAC_LENGTH and bool(value[0] & 0x02)


def is_virtual_unicast(value: bytes) -> bool:
    """Whether a MAC meets the v1.0 locally-administered unicast requirement."""
    return is_unicast(value) and is_locally_administered(value)


def validate_source_mac(value: bytes) -> bytes:
    """Validate an NFP source address and return it unchanged."""
    if not is_virtual_unicast(value):
        raise AddressValidationError("source MAC must be a locally administered unicast address")
    return value


def validate_destination_mac(value: bytes) -> bytes:
    """Validate an NFP v1.0 destination; broadcast/multicast remain reserved."""
    if not is_virtual_unicast(value):
        raise AddressValidationError(
            "destination MAC must be a locally administered unicast address in NFP v1.0"
        )
    return value


def generate_virtual_mac() -> bytes:
    """Generate a random locally-administered unicast MAC without reserving it."""
    first_octet = (secrets.randbits(8) & 0xFC) | 0x02
    return bytes([first_octet]) + secrets.token_bytes(MAC_LENGTH - 1)
