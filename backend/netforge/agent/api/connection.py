from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from ..engine import AgentError

router = APIRouter(prefix="/api/v1", tags=["connection"])


class ConnectRequest(BaseModel):
    server_url: str | None = Field(default=None, max_length=2048)


@router.post("/connect")
async def connect_agent(payload: ConnectRequest, request: Request) -> dict[str, object]:
    try:
        return await request.app.state.agent_engine.connect(payload.server_url)
    except AgentError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/disconnect")
async def disconnect_agent(request: Request) -> dict[str, str]:
    await request.app.state.agent_engine.disconnect()
    return {"status": "disconnected"}
