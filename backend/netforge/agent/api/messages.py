from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from ..engine import AgentError

router = APIRouter(prefix="/api/v1", tags=["messages"])


class MessageRequest(BaseModel):
    destination_mac: str = Field(min_length=17, max_length=17)
    content: str = Field(min_length=1, max_length=6000)


@router.post("/messages")
async def send_message(payload: MessageRequest, request: Request) -> dict[str, object]:
    try:
        return await request.app.state.agent_engine.send_text(
            payload.destination_mac, payload.content
        )
    except AgentError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/transmissions/{transmission_id}")
async def transmission(transmission_id: str, request: Request) -> dict[str, object]:
    transmissions = request.app.state.agent_engine.transmissions
    pending = next(
        (item for item in reversed(transmissions) if str(item.transmission_id) == transmission_id),
        None,
    )
    if pending is None:
        raise HTTPException(status_code=404, detail="transmission not found")
    return pending.public()
