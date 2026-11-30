from fastapi import APIRouter, Request

router = APIRouter(tags=["nodes"])


@router.get("/nodes")
async def nodes(request: Request) -> dict[str, object]:
    state = request.app.state.netforge
    return {"nodes": [node.public() for node in await state.registry.nodes()]}
