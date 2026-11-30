from pathlib import Path

import pytest
from netforge.agent import AgentConfig
from netforge.agent.identity import AgentIdentity, load_or_create_identity
from netforge.protocol import is_locally_administered, is_unicast, mac_to_bytes


def test_generated_identity_persists_in_its_own_data_directory(tmp_path: Path) -> None:
    first = load_or_create_identity(tmp_path / "agent-a", "node-a")
    second = load_or_create_identity(tmp_path / "agent-a", "node-a")
    assert first == second
    assert is_unicast(mac_to_bytes(first.virtual_mac))
    assert is_locally_administered(mac_to_bytes(first.virtual_mac))


def test_independent_directories_create_independent_identities(tmp_path: Path) -> None:
    first = load_or_create_identity(tmp_path / "agent-a", "node-a")
    second = load_or_create_identity(tmp_path / "agent-b", "node-b")
    assert first.node_id != second.node_id
    assert first.virtual_mac != second.virtual_mac


def test_identity_rejects_conflicting_persistent_configuration(tmp_path: Path) -> None:
    load_or_create_identity(tmp_path, "node-a", "02:00:00:00:00:01")
    with pytest.raises(ValueError):
        load_or_create_identity(tmp_path, "node-b")
    with pytest.raises(ValueError):
        load_or_create_identity(tmp_path, "node-a", "02:00:00:00:00:02")


@pytest.mark.parametrize(
    "kwargs",
    [
        {"server_url": "http://bad"},
        {"local_api_port": 0},
        {"reconnect_initial_delay_s": 2, "reconnect_max_delay_s": 1},
        {"maximum_message_payload": 1501},
    ],
)
def test_invalid_agent_configuration_is_rejected(kwargs: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        AgentConfig(**kwargs)  # type: ignore[arg-type]


def test_identity_validates_virtual_mac() -> None:
    with pytest.raises(ValueError):
        AgentIdentity(node_id="node-a", hostname="host", virtual_mac="FF:FF:FF:FF:FF:FF")
