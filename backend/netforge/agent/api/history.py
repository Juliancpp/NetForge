"""Paginated local Agent history backed by SQLite."""

from fastapi import APIRouter, HTTPException, Query, Request

router = APIRouter(prefix="/api/v1/history", tags=["history"])


async def page(request, table, limit, offset, **filters):
    persistence = request.app.state.agent_engine.persistence
    if not persistence.enabled or not persistence.available:
        raise HTTPException(503, "persistent history unavailable")
    records = await persistence.history(table, filters, limit, offset)
    return {"items": records, "limit": limit, "offset": offset, "has_more": len(records) == limit}


@router.get("/transmissions")
async def transmissions(
    request: Request,
    session_id: str | None = None,
    status: str | None = None,
    frame_type: str | None = None,
    start: str | None = None,
    end: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return await page(
        request,
        "transmissions",
        limit,
        offset,
        origin_session_id=session_id,
        state=status,
        frame_type=frame_type,
        start=start,
        end=end,
    )


@router.get("/transfers")
async def transfers(
    request: Request,
    session_id: str | None = None,
    transfer_id: str | None = None,
    status: str | None = None,
    direction: str | None = None,
    vlan_id: int | None = None,
    start: str | None = None,
    end: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return await page(
        request,
        "transfers",
        limit,
        offset,
        session_id=session_id,
        transfer_id=transfer_id,
        status=status,
        direction=direction,
        vlan_id=vlan_id,
        start=start,
        end=end,
    )
