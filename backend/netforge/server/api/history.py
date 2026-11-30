"""Paginated, read-only Server SQLite history."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request

router = APIRouter(prefix="/api/v1/history", tags=["history"])


async def page(request: Request, table: str, limit: int, offset: int, **filters):
    persistence = request.app.state.netforge.persistence
    if not persistence.enabled or not persistence.available:
        raise HTTPException(503, "persistent history unavailable")
    records = await persistence.history(table, filters, limit, offset)
    return {"items": records, "limit": limit, "offset": offset, "has_more": len(records) == limit}


@router.get("/sessions")
async def sessions(
    request: Request,
    node_id: str | None = None,
    session_id: str | None = None,
    vlan_id: int | None = None,
    start: str | None = None,
    end: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return await page(
        request,
        "sessions",
        limit,
        offset,
        node_id=node_id,
        session_id=session_id,
        vlan_id=vlan_id,
        start=start,
        end=end,
    )


@router.get("/events")
async def events(
    request: Request,
    event_type: str | None = None,
    node_id: str | None = None,
    session_id: str | None = None,
    vlan_id: int | None = None,
    start: str | None = None,
    end: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return await page(
        request,
        "network_events",
        limit,
        offset,
        event_type=event_type,
        node_id=node_id,
        session_id=session_id,
        vlan_id=vlan_id,
        start=start,
        end=end,
    )


@router.get("/telemetry")
async def telemetry(
    request: Request,
    node_id: str | None = None,
    session_id: str | None = None,
    vlan_id: int | None = None,
    start: str | None = None,
    end: str | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return await page(
        request,
        "telemetry_samples",
        limit,
        offset,
        reporting_session=session_id,
        node_id=node_id,
        vlan_id=vlan_id,
        start=start,
        end=end,
    )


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
        "transmission_reports",
        limit,
        offset,
        reporting_session=session_id,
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
        "transfer_reports",
        limit,
        offset,
        reporting_session=session_id,
        transfer_id=transfer_id,
        status=status,
        direction=direction,
        vlan_id=vlan_id,
        start=start,
        end=end,
    )
