"""Versioned local administration endpoints for VLAN and MAC-table operations."""

from __future__ import annotations

import hmac
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from netforge.protocol import Control, FrameType, encode_control

from ..faults import FaultType
from ..network_conditions import NetworkCondition
from ..registry import UnknownSessionError
from ..vlan import VlanError

router = APIRouter(prefix="/api/v1", tags=["administration"])


class VlanAssignmentRequest(BaseModel):
    vlan_id: int = Field(ge=1, le=4094)


class FaultRequest(BaseModel):
    fault_type: FaultType
    source_node_id: str | None = None
    destination_node_id: str | None = None
    frame_type: FrameType | None = None

    @field_validator("frame_type", mode="before")
    @classmethod
    def parse_frame_type(cls, value):
        if isinstance(value, str):
            return FrameType[value]
        return value


class LinkRequest(BaseModel):
    source_node_id: str | None = None
    destination_node_id: str | None = None


class NetworkConditionRequest(BaseModel):
    condition_id: str
    source_node_id: str | None = None
    destination_node_id: str | None = None
    latency_ms: float = Field(ge=0, le=5000)
    jitter_ms: float = Field(ge=0, le=2000)
    packet_loss: float = Field(ge=0, le=100)
    bit_error_rate: float = Field(ge=0, le=1)


def require_local_admin(request: Request, token: str | None) -> None:
    """Mutations are disabled unless the process was configured with a local token."""
    expected = request.app.state.netforge.config.admin_token
    if expected is None or token is None or not hmac.compare_digest(token, expected):
        raise HTTPException(status_code=403, detail="local administrator token required")


@router.get("/admin/session")
async def admin_session(
    request: Request,
    response: Response,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, bool]:
    """Validate an administrator credential without changing server state."""
    cache_headers = {
        "Cache-Control": "no-store, max-age=0",
        "Pragma": "no-cache",
    }
    response.headers.update(cache_headers)
    try:
        require_local_admin(request, x_netforge_admin_token)
    except HTTPException as exc:
        exc.headers = cache_headers
        raise
    return {"authenticated": True}


@router.get("/mac-table")
async def mac_table(request: Request) -> dict[str, object]:
    entries = await request.app.state.netforge.mac_table.snapshot()
    return {"entries": [entry.public() for entry in entries]}


@router.delete("/mac-table")
async def clear_mac_table(
    request: Request, x_netforge_admin_token: str | None = Header(default=None)
) -> dict[str, object]:
    require_local_admin(request, x_netforge_admin_token)
    entries = await request.app.state.netforge.mac_table.clear()
    request.app.state.netforge.events.emit(
        "MAC_TABLE_CLEARED", "administrator cleared MAC table", details={"count": len(entries)}
    )
    return {"cleared": len(entries)}


@router.get("/vlans")
async def vlans(request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    memberships = {
        vlan_id: [node.public() for node in await state.registry.nodes_in_vlan(vlan_id)]
        for vlan_id in state.vlans.vlan_ids
    }
    return {"vlans": state.vlans.public(memberships)}


@router.get("/vlans/{vlan_id}")
async def vlan(vlan_id: int, request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    try:
        state.vlans.validate(vlan_id)
    except VlanError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "vlan_id": vlan_id,
        "members": [node.public() for node in await state.registry.nodes_in_vlan(vlan_id)],
    }


@router.put("/nodes/{node_id}/vlan")
async def assign_vlan(
    node_id: str,
    payload: VlanAssignmentRequest,
    request: Request,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, object]:
    require_local_admin(request, x_netforge_admin_token)
    state = request.app.state.netforge
    try:
        state.vlans.validate(payload.vlan_id)
        node = await state.registry.assign_vlan(node_id, payload.vlan_id)
        state.persistence.session_vlan(node.session_id, node.vlan_id)
    except VlanError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except UnknownSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    removed = await state.mac_table.remove_by_session(node.session_id)
    for entry in removed:
        state.events.emit(
            "MAC_REMOVED",
            "VLAN reassignment invalidated learned MAC",
            session_id=node.session_id,
            node_id=entry.node_id,
            details={"vlan_id": entry.vlan_id},
        )
    sent = await state.connections.send_text(
        node.session_id,
        encode_control(
            Control(
                request_id=uuid4(),
                protocol_version=1,
                session_id=node.session_id,
                action="VLAN_ASSIGN",
                target=node.node_id,
                parameters={"vlan_id": node.vlan_id},
            )
        ),
    )
    if not sent:
        raise HTTPException(status_code=409, detail="node connection is no longer available")
    state.events.emit(
        "VLAN_CHANGED",
        "administrator reassigned node VLAN",
        session_id=node.session_id,
        node_id=node.node_id,
        details={"vlan_id": node.vlan_id},
    )
    return {"node": node.public(), "removed_mac_entries": len(removed)}


@router.get("/faults")
async def faults(request: Request) -> dict[str, object]:
    return {"rules": [rule.public() for rule in request.app.state.netforge.faults.rules]}


@router.post("/faults")
async def arm_fault(
    payload: FaultRequest,
    request: Request,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, object]:
    require_local_admin(request, x_netforge_admin_token)
    rule = request.app.state.netforge.faults.arm(
        payload.fault_type,
        payload.source_node_id,
        payload.destination_node_id,
        payload.frame_type,
    )
    request.app.state.netforge.events.emit(
        "FAULT_ARMED", "one-shot fault armed", details=rule.public()
    )
    return rule.public()


@router.delete("/faults/{rule_id}")
async def cancel_fault(
    rule_id: str, request: Request, x_netforge_admin_token: str | None = Header(default=None)
) -> dict[str, object]:
    require_local_admin(request, x_netforge_admin_token)
    before = len(request.app.state.netforge.faults.rules)
    request.app.state.netforge.faults.rules = [
        r for r in request.app.state.netforge.faults.rules if str(r.rule_id) != rule_id
    ]
    return {"cancelled": before != len(request.app.state.netforge.faults.rules)}


@router.get("/network-conditions")
async def network_conditions(request: Request) -> dict[str, object]:
    return {
        "conditions": [
            c.public() for c in request.app.state.netforge.conditions.conditions.values()
        ]
    }


@router.put("/network-conditions")
async def put_network_condition(
    payload: NetworkConditionRequest,
    request: Request,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, object]:
    require_local_admin(request, x_netforge_admin_token)
    condition = NetworkCondition(**payload.model_dump())
    request.app.state.netforge.conditions.replace(condition)
    return condition.public()


@router.delete("/network-conditions")
async def delete_network_conditions(
    request: Request,
    condition_id: str | None = None,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, int]:
    require_local_admin(request, x_netforge_admin_token)
    return {"deleted": request.app.state.netforge.conditions.delete(condition_id)}


@router.get("/paused-links")
async def paused_links(request: Request) -> dict[str, object]:
    return {"links": list(request.app.state.netforge.faults.paused_links)}


@router.post("/paused-links")
async def pause_link(
    payload: LinkRequest,
    request: Request,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, str]:
    require_local_admin(request, x_netforge_admin_token)
    request.app.state.netforge.faults.pause(payload.source_node_id, payload.destination_node_id)
    request.app.state.netforge.events.emit("LINK_PAUSED", "link paused")
    return {"status": "paused"}


@router.delete("/paused-links")
async def restore_link(
    payload: LinkRequest,
    request: Request,
    x_netforge_admin_token: str | None = Header(default=None),
) -> dict[str, str]:
    require_local_admin(request, x_netforge_admin_token)
    request.app.state.netforge.faults.restore(payload.source_node_id, payload.destination_node_id)
    request.app.state.netforge.events.emit("LINK_RESTORED", "link restored")
    return {"status": "restored"}
