"""Check the production cookie policy and session lifecycle through HTTP."""

import os
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from api.app import create_app
from modules.user.models import BrowserSessionORM, UserORM
from shared.config import get_settings
from shared.db.session import get_db


@pytest.mark.skipif(not os.getenv("FAIRSPLIT_TEST_DATABASE_URL"), reason="Requires disposable DB")
async def test_browser_session_lifecycle(monkeypatch, redis_lifecycle):
    origin = "https://fairsplit.test"
    monkeypatch.setattr(get_settings(), "environment", "production")
    monkeypatch.setattr(get_settings(), "app_base_url", origin)
    engine = create_async_engine(os.environ["FAIRSPLIT_TEST_DATABASE_URL"])
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = create_app()

    async def database():
        async with sessions() as session:
            yield session
            await session.commit()

    app.dependency_overrides[get_db] = database
    transport = httpx.ASGITransport(app=app)
    cookie_name = "__Host-fairsplit_session"
    try:
        async with httpx.AsyncClient(transport=transport, base_url=origin) as browser:
            credentials = {
                "email": f"session-{uuid4().hex}@example.com",
                "password": "test-session-password",
            }
            assert (
                await browser.post("/users/", json={**credentials, "name": "Session QA"})
            ).status_code == 201
            assert (await browser.post("/auth/session/login", json=credentials)).status_code == 403
            browser.headers["Origin"] = origin
            assert (await browser.post("/auth/session/refresh")).json() is None
            signed_in = await browser.post("/auth/session/login", json=credentials)
            assert signed_in.status_code == 200
            profile = signed_in.json()
            assert profile["email"] == credentials["email"]
            assert "access_token" not in profile and "refresh_token" not in profile
            cookie = signed_in.headers["set-cookie"]
            for attribute in ("HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=604800"):
                assert attribute in cookie
            assert "Domain=" not in cookie and signed_in.headers["cache-control"] == "no-store"
            original_cookie = browser.cookies[cookie_name]
            assert (await browser.get("/users/me")).json()["id"] == profile["id"]
            assert (
                await browser.post(
                    "/groups/", json={"name": "QA"}, headers={"Origin": "https://different.test"}
                )
            ).status_code == 403
            async with sessions.begin() as session:
                await session.execute(
                    update(BrowserSessionORM)
                    .where(BrowserSessionORM.user_id == profile["id"])
                    .values(access_expires_at=datetime.now(UTC) - timedelta(seconds=1))
                )
            assert (await browser.get("/users/me")).status_code == 401
            refreshed = await browser.post("/auth/session/refresh")
            assert refreshed.json()["id"] == profile["id"]
            assert "set-cookie" not in refreshed.headers
            assert (await browser.get("/users/me")).status_code == 200
            assert (
                await browser.post(
                    "/auth/session/logout", headers={"Origin": "https://different.test"}
                )
            ).status_code == 403
            logged_out = await browser.post("/auth/session/logout")
            assert logged_out.status_code == 204
            assert "Max-Age=0" in logged_out.headers["set-cookie"]
            assert cookie_name not in browser.cookies
            old_cookie = {"Cookie": f"{cookie_name}={original_cookie}"}
            assert (await browser.get("/users/me", headers=old_cookie)).status_code == 401
            assert (
                await browser.post("/auth/session/refresh", headers=old_cookie)
            ).status_code == 401

            identity = {"email": credentials["email"], "user_metadata": {"full_name": "Session QA"}}
            with patch("api.routes.auth.verified_supabase_user", AsyncMock(return_value=identity)):
                oauth = await browser.post(
                    "/auth/session/oauth", headers={"Authorization": "Bearer provider-fixture"}
                )
            assert oauth.status_code == 200 and oauth.json()["id"] == profile["id"]
            assert browser.cookies[cookie_name] != original_cookie
            async with sessions.begin() as session:
                await session.execute(
                    update(UserORM)
                    .where(UserORM.id == profile["id"])
                    .values(password_changed_at=datetime.now(UTC))
                )
            assert (await browser.get("/users/me")).status_code == 401
            assert (await browser.post("/auth/session/refresh")).status_code == 401
    finally:
        await engine.dispose()
