import httpx
import pytest
from netforge.server.config import ServerConfig
from netforge.server.main import create_app


@pytest.mark.asyncio
async def test_admin_session_validates_without_side_effects() -> None:
    app = create_app(ServerConfig(admin_token="classroom-secret"))
    state = app.state.netforge
    before = {
        "faults": tuple(state.faults.rules),
        "paused_links": tuple(state.faults.paused_links),
        "conditions": tuple(state.conditions.conditions.items()),
        "mac_table": tuple(await state.mac_table.snapshot()),
    }
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(
            "/api/v1/admin/session",
            headers={"X-NetForge-Admin-Token": "classroom-secret"},
        )

    assert response.status_code == 200
    assert response.json() == {"authenticated": True}
    assert "classroom-secret" not in response.text
    assert response.headers["cache-control"] == "no-store, max-age=0"
    assert response.headers["pragma"] == "no-cache"
    assert tuple(state.faults.rules) == before["faults"]
    assert tuple(state.faults.paused_links) == before["paused_links"]
    assert tuple(state.conditions.conditions.items()) == before["conditions"]
    assert tuple(await state.mac_table.snapshot()) == before["mac_table"]


@pytest.mark.asyncio
@pytest.mark.parametrize("headers", [{}, {"X-NetForge-Admin-Token": "incorrect"}])
async def test_admin_session_rejects_missing_or_invalid_credentials(
    headers: dict[str, str],
) -> None:
    app = create_app(ServerConfig(admin_token="classroom-secret"))
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/api/v1/admin/session", headers=headers)

    assert response.status_code == 403
    assert "classroom-secret" not in response.text
    assert response.headers["cache-control"] == "no-store, max-age=0"
    assert response.headers["pragma"] == "no-cache"
