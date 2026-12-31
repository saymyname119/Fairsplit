"""A failed commit must not turn into an HTTP success."""

from unittest.mock import AsyncMock, patch

import httpx

from api.app import create_app
from api.auth_dependency import get_current_user
from api.group_access import require_member
from shared.db.session import get_db


async def test_settlement_commit_failure_precedes_http_success():
    app = create_app()
    app.dependency_overrides[require_member] = lambda: None
    app.dependency_overrides[get_current_user] = lambda: {"user_id": "a"}

    async def failed_commit():
        yield AsyncMock()
        raise RuntimeError("simulated commit failure")

    app.dependency_overrides[get_db] = failed_commit
    result = {
        "id": "st1",
        "group_id": "g",
        "from_user_id": "a",
        "to_user_id": "b",
        "amount": "10",
    }
    with patch("api.routes.ledger.LedgerService.record_settlement", AsyncMock(return_value=result)):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            response = await client.post(
                "/groups/g/settle",
                json={**result, "expected_version": 0, "idempotency_key": "key"},
            )
    assert response.status_code == 500
