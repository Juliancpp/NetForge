"""Authoritative logical VLAN policy; this is not IEEE 802.1Q configuration."""

from __future__ import annotations

from dataclasses import dataclass

from netforge.protocol.constants import MAX_VLAN_ID, MIN_VLAN_ID


class VlanError(ValueError):
    """A VLAN is outside the server-administered logical segment set."""


@dataclass(frozen=True, slots=True)
class VlanManager:
    vlan_ids: tuple[int, ...] = (10, 20, 30)

    def __post_init__(self) -> None:
        if not self.vlan_ids or len(set(self.vlan_ids)) != len(self.vlan_ids):
            raise VlanError("VLAN list must be non-empty and unique")
        if any(not MIN_VLAN_ID <= vlan <= MAX_VLAN_ID for vlan in self.vlan_ids):
            raise VlanError("configured VLAN is outside NFP range")

    def validate(self, vlan_id: int) -> int:
        if vlan_id not in self.vlan_ids:
            raise VlanError(f"VLAN {vlan_id} is not managed by this server")
        return vlan_id

    def public(self, memberships: dict[int, list[dict[str, object]]]) -> list[dict[str, object]]:
        return [
            {"vlan_id": vlan_id, "members": memberships.get(vlan_id, [])}
            for vlan_id in self.vlan_ids
        ]
