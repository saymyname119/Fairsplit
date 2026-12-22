"""tests/unit/test_auth_dependency.py — JWT auth dependency tests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import Request
from jose import jwt

from api.auth_dependency import get_current_user
from modules.user.models import SESSION_VERSION
from shared.errors import AuthenticationError

SECRET = "test-secret-key"
ALGORITHM = "HS256"
REQUEST = Request({"type": "http"})


def _make_token(
    user_id: str = "user-123",
    email: str = "test@example.com",
    token_type: str = "access",
    expired: bool = False,
) -> str:
    exp = datetime.now(UTC) + (timedelta(hours=-1) if expired else timedelta(hours=1))
    payload = {
        "sub": user_id,
        "email": email,
        "exp": exp,
        "type": token_type,
        "session_version": SESSION_VERSION,
    }
    return str(jwt.encode(payload, SECRET, algorithm=ALGORITHM))


@pytest.mark.asyncio
async def test_valid_access_token():
    token = _make_token()
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(
        is_active=True,
        deleted_at=None,
        password_changed_at=None,
        email="test@example.com",
        email_verified_at=None,
    )
    result = await get_current_user(REQUEST, token, db)
    assert result["user_id"] == "user-123"
    assert result["email"] == "test@example.com"


@pytest.mark.asyncio
async def test_expired_token_raises():
    token = _make_token(expired=True)
    with pytest.raises(AuthenticationError, match="Invalid or expired"):
        await get_current_user(REQUEST, token)


@pytest.mark.asyncio
async def test_refresh_token_rejected():
    token = _make_token(token_type="refresh")
    with pytest.raises(AuthenticationError, match="expected access token"):
        await get_current_user(REQUEST, token)


@pytest.mark.asyncio
async def test_malformed_token_raises():
    with pytest.raises(AuthenticationError, match="Invalid or expired"):
        await get_current_user(REQUEST, "not-a-valid-jwt")


@pytest.mark.asyncio
async def test_missing_sub_raises():
    payload = {
        "email": "test@example.com",
        "exp": datetime.now(UTC) + timedelta(hours=1),
        "type": "access",
        "session_version": SESSION_VERSION,
    }
    token = jwt.encode(payload, SECRET, algorithm=ALGORITHM)
    with pytest.raises(AuthenticationError, match="Invalid token payload"):
        await get_current_user(REQUEST, token)
