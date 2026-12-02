"""Public classroom discovery and admission endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from netforge.protocol.addressing import mac_to_bytes, validate_source_mac

from ..classroom import ClassroomAdmissionError

router = APIRouter(prefix="/api/v1/classroom", tags=["classroom"])

NodeId = Annotated[
    str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
]


class AdmissionRequest(BaseModel):
    node_id: NodeId
    virtual_mac: str = Field(min_length=17, max_length=17)
    code: str | None = Field(default=None, max_length=128)


@router.get("")
async def classroom_info(request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    nodes = await state.registry.nodes()
    clients = {"browser": 0, "native": 0, "unknown": 0}
    for node in nodes:
        key = node.client_type if node.client_type in clients else "unknown"
        clients[key] += 1
    return {
        **state.classroom.public(),
        "online_participants": len(nodes),
        "clients": clients,
    }


@router.post("/admissions", status_code=201)
async def create_admission(
    payload: AdmissionRequest, request: Request
) -> dict[str, object]:
    state = request.app.state.netforge
    try:
        validate_source_mac(mac_to_bytes(payload.virtual_mac))
        online_sessions = len(await state.registry.nodes())
        ticket = await state.classroom.issue(
            remote_ip=request.client.host if request.client else "unknown",
            node_id=payload.node_id,
            virtual_mac=payload.virtual_mac,
            code=payload.code,
            online_sessions=online_sessions,
        )
    except ClassroomAdmissionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {
        "ticket": ticket.value,
        "expires_in_seconds": state.config.classroom_ticket_ttl_s,
        "node_id": ticket.node_id,
        "virtual_mac": ticket.virtual_mac,
    }
