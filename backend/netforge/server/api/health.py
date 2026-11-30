from fastapi import APIRouter, Request

router = APIRouter(tags=["health"])


@router.get("/health")
async def health(request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    nodes = await state.registry.nodes()
    return {"status": "ok", "service": "netforge", "online_nodes": len(nodes)}
