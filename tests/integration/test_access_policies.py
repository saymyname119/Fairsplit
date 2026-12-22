"""Exercise account, membership, and payment authorization through the HTTP API."""

import asyncio
import os
from decimal import Decimal
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from api.app import create_app
from shared.db.session import get_db


@pytest.mark.skipif(not os.getenv("FAIRSPLIT_TEST_DATABASE_URL"), reason="Requires disposable DB")
async def test_verified_group_access_and_currency_safe_payments(redis_lifecycle):
    engine = create_async_engine(os.environ["FAIRSPLIT_TEST_DATABASE_URL"])
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = create_app()

    async def database():
        async with sessions.begin() as session:
            yield session

    app.dependency_overrides[get_db] = database
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            await exercise_group_access(client)
    finally:
        await engine.dispose()


async def exercise_group_access(client):
    suffix = uuid4().hex
    owner_email = f"owner-{suffix}@example.com"
    guest_email = f"guest-{suffix}@example.com"

    async def call(method, path, status=200, body=None, auth=None):
        response = await client.request(method, path, json=body, headers=auth)
        assert response.status_code == status, response.text
        return response.json() if response.content else None

    async def password_account(email, name):
        credentials = {"email": email, "password": "integration-test-password"}
        user = await call("POST", "/users/", 201, {**credentials, "name": name})
        tokens = await call("POST", "/auth/login", body=credentials)
        return user["id"], {"Authorization": "Bearer " + tokens["access_token"]}

    async def verified_account(email, name):
        identity = {
            "email": email,
            "id": str(uuid4()),
            "email_confirmed_at": "now",
            "user_metadata": {"full_name": name},
        }
        with patch("api.routes.auth.verified_supabase_user", AsyncMock(return_value=identity)):
            result = await call("POST", "/auth/oauth-sync", auth={"Authorization": "Bearer stub"})
        return result["user"]["id"], {"Authorization": "Bearer " + result["tokens"]["access_token"]}

    owner, owner_auth = await password_account(owner_email, "Owner")
    guest, unverified_auth = await password_account(guest_email, "Guest")
    outsider, outsider_auth = await verified_account(f"outsider-{suffix}@example.com", "Outsider")
    assert (await call("GET", "/users/me", auth=owner_auth))["id"] == owner
    eur_id = (
        await call("POST", "/groups/", 201, {"name": "Euro group", "currency": "EUR"}, owner_auth)
    )["id"]
    eur = f"/groups/{eur_id}"
    await call("GET", eur, 403, auth=outsider_auth)
    await call("GET", f"/users/{owner}", 403, auth=outsider_auth)
    await call("GET", f"/users/{owner}/balances", 403, auth=outsider_auth)

    invite = await call("POST", eur + "/invitations", 201, {"email": guest_email}, owner_auth)
    payload = {"token": invite["token"]}
    await call("POST", "/invitations/accept", 401, payload)
    await call("POST", "/invitations/accept", 403, payload, outsider_auth)
    await call("POST", "/invitations/accept", 403, payload, unverified_auth)
    verified_guest, guest_auth = await verified_account(guest_email, "Guest")
    assert guest == verified_guest
    await call("GET", "/users/me", 401, auth=unverified_auth)
    joins = await asyncio.gather(
        *(call("POST", "/invitations/accept", body=payload, auth=guest_auth) for _ in range(2))
    )
    assert joins == [{"group_id": eur_id}] * 2
    await call("GET", eur, auth=guest_auth)
    await call("GET", eur + "/invitations", 403, auth=guest_auth)
    for _ in range(2):
        cancelled = await call(
            "POST",
            eur + "/invitations",
            201,
            {"email": f"cancel-{suffix}@example.com"},
            owner_auth,
        )
        await call("DELETE", f"/invitations/{cancelled['id']}", 204, auth=owner_auth)

    usd_id = (await call("POST", "/groups/", 201, {"name": "Dollar group"}, owner_auth))["id"]
    usd = f"/groups/{usd_id}"
    await call("POST", usd + "/members", body={"user_id": guest}, auth=owner_auth)
    await call("POST", eur + "/members", body={"user_id": outsider}, auth=owner_auth)
    for group, amount in ((eur, "40"), (usd, "24")):
        await call(
            "POST",
            group + "/expenses",
            201,
            {
                "paid_by_id": owner,
                "amount": amount,
                "description": "Meal",
                "split_type": "equal",
                "participants": [owner, guest],
            },
            owner_auth,
        )
    balance = await call("GET", f"/users/{guest}/balances", auth=guest_auth)
    assert {code: Decimal(total["net"]) for code, total in balance["by_currency"].items()} == {
        "EUR": Decimal(-20),
        "USD": Decimal(-12),
    }

    plan = await call("GET", eur + "/balances/simplified", auth=guest_auth)
    payment_body = {
        **plan["simplified"][0],
        "expected_version": plan["version"],
        "idempotency_key": "owned-payment",
    }
    await call("POST", eur + "/settle", 403, payment_body, outsider_auth)
    payment = await call("POST", eur + "/settle", 201, payment_body, guest_auth)
    assert payment["recorded_by_id"] == guest
    reverse_url = f"{eur}/settlements/{payment['id']}/reverse"
    reverse_body = {"expected_version": plan["version"] + 1, "idempotency_key": "owned-reversal"}
    await call("POST", reverse_url, 403, reverse_body, outsider_auth)
    reversal = await call("POST", reverse_url, body=reverse_body, auth=owner_auth)
    assert reversal["recorded_by_id"] == owner
