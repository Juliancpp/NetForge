import pytest
from netforge.protocol.addressing import (
    generate_virtual_mac,
    is_broadcast,
    is_locally_administered,
    is_multicast,
    is_unicast,
    mac_to_bytes,
    mac_to_text,
    validate_source_mac,
)
from netforge.protocol.exceptions import AddressValidationError


def test_mac_text_and_bytes_round_trip() -> None:
    raw = mac_to_bytes("02:00:00:00:00:01")
    assert raw == b"\x02\x00\x00\x00\x00\x01"
    assert mac_to_text(raw) == "02:00:00:00:00:01"


@pytest.mark.parametrize("value", ["02:00:00:00:00", "02:00:00:00:00:GG", "020000000001", 2])
def test_invalid_mac_text_is_rejected(value: object) -> None:
    with pytest.raises(AddressValidationError):
        mac_to_bytes(value)  # type: ignore[arg-type]


def test_local_unicast_and_multicast_classification() -> None:
    local = mac_to_bytes("02:00:00:00:00:01")
    multicast = mac_to_bytes("01:00:5E:00:00:01")
    broadcast = b"\xff" * 6
    assert is_unicast(local)
    assert is_locally_administered(local)
    assert not is_multicast(local)
    assert is_multicast(multicast)
    assert not is_unicast(multicast)
    assert is_broadcast(broadcast)
    assert is_multicast(broadcast)


def test_generated_virtual_mac_is_locally_administered_unicast() -> None:
    generated = generate_virtual_mac()
    assert len(generated) == 6
    assert is_unicast(generated)
    assert is_locally_administered(generated)


@pytest.mark.parametrize("invalid", [b"\xff" * 6, b"\x01\x00\x5e\x00\x00\x01", b"\x00" * 6])
def test_invalid_virtual_sources_are_rejected(invalid: bytes) -> None:
    with pytest.raises(AddressValidationError):
        validate_source_mac(invalid)
