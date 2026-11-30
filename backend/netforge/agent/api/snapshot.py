import httpx
from fastapi import APIRouter, Request

from ..engine import AgentError
from ..models import ConnectionState

router = APIRouter(prefix="/api/v1", tags=["snapshot"])


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "netforge-agent"}


@router.get("/status")
async def status(request: Request) -> dict[str, object]:
    return await request.app.state.agent_engine.state.snapshot()


@router.get("/nodes")
async def nodes(request: Request) -> dict[str, object]:
    engine = request.app.state.agent_engine
    state = await engine.state.snapshot()
    if state["connection_state"] != ConnectionState.ONLINE:
        return {"nodes": state["known_nodes"], "source": "cached Agent state"}
    try:
        known_nodes = await engine.refresh_nodes()
    except (AgentError, httpx.HTTPError):
        return {"nodes": state["known_nodes"], "source": "cached Agent state"}
    return {"nodes": known_nodes, "source": "server GET /nodes fallback"}


@router.get("/snapshot")
async def snapshot(request: Request) -> dict[str, object]:
    engine = request.app.state.agent_engine
    state = await engine.state.snapshot()
    return {
        **state,
        "transfers": engine.transfers.history(),
        "metrics": engine.metrics.public(),
        "events": [event.public() for event in engine.events.recent()],
        "transmissions": [item.public() for item in engine.transmissions],
    }


@router.get("/frames")
async def frames(request: Request) -> dict[str, object]:
    engine = request.app.state.agent_engine
    state = await engine.state.snapshot()
    return {
        "frames": [frame.public() for frame in engine.state.frames],
        "count": len(engine.state.frames),
        "state": state["connection_state"],
    }


@router.get("/metrics")
async def metrics(request: Request) -> dict[str, object]:
    engine = request.app.state.agent_engine
    return {"metrics": engine.metrics.public(), "persistence": engine.persistence.public()}
