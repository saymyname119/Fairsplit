"""Search, pagination and spending totals through the group membership guard."""

import os
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from api.app import create_app
from api.auth_dependency import get_current_user
from modules.expense.models import ExpenseORM, SplitORM
from modules.group.models import GroupMemberORM, GroupORM
from modules.user.models import UserORM
from shared.db.session import get_db


@pytest_asyncio.fixture
async def session():
    engine = create_async_engine(os.environ["FAIRSPLIT_TEST_DATABASE_URL"])
    try:
        async with async_sessionmaker(engine)() as session:
            yield session
    finally:
        await engine.dispose()


@pytest.mark.skipif(not os.getenv("FAIRSPLIT_TEST_DATABASE_URL"), reason="Requires disposable DB")
async def test_expense_history(session):
    owner, guest, other = [str(uuid4()) for _ in range(3)]
    session.add_all(
        [
            UserORM(id=uid, name=uid, email=f"{uid}@example.com", hashed_password="test")
            for uid in (owner, guest, other)
        ]
    )
    await session.flush()
    group = GroupORM(name="History", created_by_id=owner, currency="INR")
    session.add(group)
    await session.flush()
    for uid in (owner, guest):
        session.add(GroupMemberORM(group_id=group.id, user_id=uid))
    await session.flush()

    actor = {"user_id": owner, "email_verified": True}
    app = create_app()
    app.dependency_overrides[get_db] = lambda: session
    app.dependency_overrides[get_current_user] = lambda: actor
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = f"/groups/{group.id}/expenses"
        history = path + "/history"
        empty = (await client.get(history)).json()
        assert empty["items"] == empty["payer_ids"] == []
        assert empty["total_count"] == empty["matching_count"] == 0
        assert Decimal(empty["total_amount"]) == 0

        old_id = await seed_expenses(session, group.id, owner, guest, other)
        page = (await client.get(history)).json()
        assert page["total_count"] == page["matching_count"] == 51
        assert Decimal(page["total_amount"]) == Decimal("15.1234")
        assert set(page["payer_ids"]) == {owner, guest}
        assert len(page["items"]) == 50
        ids = [row["id"] for row in page["items"]]
        assert ids == sorted(ids, reverse=True)
        assert (await client.get(path)).json() == page["items"]

        last = (await client.get(history, params={"offset": 50})).json()
        assert [row["id"] for row in last["items"]] == [old_id]
        assert last["items"][0]["currency"] == "INR"
        assert len(last["items"][0]["splits"]) == 2
        assert last["total_amount"] == page["total_amount"]

        params = {"search": "  DiNnEr 10%_  "}
        search = (await client.get(history, params=params)).json()
        assert search["matching_count"] == 2
        params["paid_by_id"] = guest
        filtered = (await client.get(history, params=params)).json()
        assert filtered["matching_count"] == 1
        assert filtered["items"] == last["items"]
        for field in ("total_amount", "total_count", "payer_ids"):
            assert filtered[field] == page[field]

        for query in ({"limit": 0}, {"limit": 101}, {"offset": -1}, {"search": "a" * 501}):
            assert (await client.get(history, params=query)).status_code == 422
        actor["user_id"] = other
        assert (await client.get(history)).status_code == 403


async def seed_expenses(session, group_id, owner, guest, other):
    now = datetime.now(UTC)

    def expense(payer, description, amount="0.10", **kwargs):
        return ExpenseORM(
            group_id=group_id,
            paid_by_id=payer,
            amount=Decimal(amount),
            description=description,
            split_type="equal",
            **kwargs,
        )

    # The only expense paid by the guest lies beyond the first page.
    old = expense(guest, "Dinner 10%_off", "10.1234", created_at=now - timedelta(days=1))
    session.add(old)
    session.add(expense(other, "Dinner 10%_off", "999", deleted_at=now))
    session.add(expense(owner, "Dinner 10%_off", created_at=now))
    session.add_all([expense(owner, "Dinner 100", created_at=now) for _ in range(49)])
    await session.flush()
    for uid in (owner, guest):
        session.add(
            SplitORM(
                expense_id=old.id, user_id=uid, group_id=group_id, owed_amount=Decimal("5.0617")
            )
        )
    await session.flush()
    return old.id
