"""tests/unit/test_expense_service.py — ExpenseService unit tests."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest

from modules.expense import ExpenseService, UpdateExpenseRequest
from modules.expense.models import ExpenseORM, SplitORM
from shared.errors import DomainError, ForbiddenError, NotFoundError


@pytest.fixture
def mock_session():
    return AsyncMock()


@pytest.fixture
def expense_service(mock_session):
    service = ExpenseService(mock_session)
    service._group_repo.is_member = AsyncMock(return_value=True)
    service._group_repo.get_by_id_or_raise = AsyncMock(
        return_value=type("Group", (), {"currency": "INR"})()
    )
    return service


def _make_mock_expense(
    expense_id: str = "exp-1",
    group_id: str = "g1",
) -> ExpenseORM:
    e = MagicMock(spec=ExpenseORM)
    e.id = expense_id
    e.group_id = group_id
    e.paid_by_id = "user-1"
    e.amount = Decimal("30")
    e.description = "Dinner"
    e.split_type = "equal"
    e.notes = None
    e.deleted_at = None
    e.created_at = datetime.now()
    return e


def _make_mock_split(
    expense_id: str = "exp-1",
    user_id: str = "user-1",
    owed: Decimal = Decimal("15"),
) -> SplitORM:
    s = MagicMock(spec=SplitORM)
    s.expense_id = expense_id
    s.user_id = user_id
    s.group_id = "g1"
    s.owed_amount = owed
    s.percentage = None
    s.share = None
    return s


@pytest.mark.asyncio
async def test_get_expense_happy_path(expense_service):
    mock_expense = _make_mock_expense()
    mock_splits = [
        _make_mock_split(user_id="user-1", owed=Decimal("15")),
        _make_mock_split(user_id="user-2", owed=Decimal("15")),
    ]
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(mock_expense, mock_splits))

    result = await expense_service.get_expense("exp-1")
    assert result.id == "exp-1"
    assert result.currency == "INR"
    assert result.amount == Decimal("30")
    assert len(result.splits) == 2


@pytest.mark.asyncio
async def test_get_expense_not_found(expense_service):
    expense_service._repo.get_by_id_or_raise = AsyncMock(
        side_effect=NotFoundError("Expense", "exp-999")
    )

    with pytest.raises(NotFoundError):
        await expense_service.get_expense("exp-999")


@pytest.mark.asyncio
async def test_get_expense_soft_deleted(expense_service):
    mock_expense = _make_mock_expense()
    mock_expense.deleted_at = datetime.now()
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(mock_expense, []))

    with pytest.raises(NotFoundError):
        await expense_service.get_expense("exp-1")


@pytest.mark.asyncio
async def test_list_expenses_happy_path(expense_service):
    mock_group = MagicMock()
    expense_service._group_repo.get_by_id = AsyncMock(return_value=mock_group)

    expense1 = _make_mock_expense(expense_id="exp-1")
    expense2 = _make_mock_expense(expense_id="exp-2")
    splits1 = [_make_mock_split(expense_id="exp-1")]
    splits2 = [_make_mock_split(expense_id="exp-2")]

    expense_service._repo.list_by_group = AsyncMock(
        return_value=[(expense1, splits1), (expense2, splits2)]
    )

    expense_service._group_repo.get_by_id.return_value.currency = "INR"
    result = await expense_service.list_expenses("g1", limit=50, offset=0)
    assert len(result) == 2
    assert result[0].id == "exp-1"
    assert result[1].id == "exp-2"


@pytest.mark.asyncio
async def test_list_expenses_group_not_found(expense_service):
    expense_service._group_repo.get_by_id = AsyncMock(return_value=None)

    with pytest.raises(NotFoundError):
        await expense_service.list_expenses("g-missing")


@pytest.mark.asyncio
async def test_update_expense_happy_path(expense_service):
    mock_expense = _make_mock_expense()
    mock_splits = [_make_mock_split(), _make_mock_split(user_id="user-2")]
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(mock_expense, mock_splits))

    req = UpdateExpenseRequest(description="Updated Dinner", amount=Decimal("45"))
    updated = await expense_service.update_expense("exp-1", req, updated_by_id="user-1")

    assert updated.description == "Updated Dinner"
    assert updated.amount == Decimal("45")
    assert [s.owed_amount for s in updated.splits] == [Decimal("22.5"), Decimal("22.5")]
    assert mock_expense.description == "Updated Dinner"


@pytest.mark.parametrize(
    ("strategy", "original", "weights", "expected"),
    [
        ("equal", ["0.0033", "0.0033", "0.0034"], None, ["100", "100", "100"]),
        ("percent", ["0.0017", "0.0083"], ["16.6667", "83.3333"], ["50.0001", "249.9999"]),
        ("share", ["0.0017", "0.0083"], ["1", "5"], ["50", "250"]),
        ("exact", ["0.0017", "0.0083"], None, ["51", "249"]),
    ],
)
@pytest.mark.asyncio
async def test_amount_only_edit_preserves_split_rule(
    expense_service, strategy, original, weights, expected
):
    expense = _make_mock_expense()
    expense.amount = Decimal("0.01")
    expense.split_type = strategy
    rows = [
        _make_mock_split(user_id=f"user-{i}", owed=Decimal(value))
        for i, value in enumerate(original, start=1)
    ]
    if weights:
        for row, weight in zip(rows, weights, strict=True):
            if strategy == "percent":
                row.percentage = Decimal(weight)
            else:
                row.share = Decimal(weight)
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(expense, rows))

    updated = await expense_service.update_expense(
        expense.id, UpdateExpenseRequest(amount=Decimal("300")), updated_by_id="user-1"
    )

    amounts = list(map(Decimal, expected))
    assert [s.owed_amount for s in updated.splits] == amounts
    assert [s.owed_amount for s in rows] == amounts
    if weights:
        values = [s.percentage if strategy == "percent" else s.share for s in updated.splits]
        assert values == list(map(Decimal, weights))


@pytest.mark.asyncio
async def test_amount_only_edit_requires_original_percentages(expense_service):
    expense = _make_mock_expense()
    expense.split_type = "percent"
    rows = [_make_mock_split(), _make_mock_split(user_id="user-2")]
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(expense, rows))

    with pytest.raises(DomainError, match="original split values"):
        await expense_service.update_expense(
            expense.id, UpdateExpenseRequest(amount=Decimal("300")), updated_by_id="user-1"
        )
    assert expense.amount == Decimal("30")
    assert all(row.owed_amount == Decimal("15") for row in rows)


async def test_exact_edit_distributes_tiny_total_across_original_shares(expense_service):
    expense = _make_mock_expense()
    expense.amount = Decimal("4")
    expense.split_type = "exact"
    rows = [_make_mock_split(user_id=f"user-{i}", owed=Decimal("1")) for i in range(1, 5)]
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(expense, rows[::-1]))
    updated = await expense_service.update_expense(
        expense.id, UpdateExpenseRequest(amount=Decimal("0.0002")), updated_by_id="user-1"
    )
    ordered = sorted(updated.splits, key=lambda s: s.user_id)
    assert [s.owed_amount for s in ordered] == [0, 0, Decimal("0.0001"), Decimal("0.0001")]


@pytest.mark.asyncio
async def test_update_expense_unauthorized(expense_service):
    mock_expense = _make_mock_expense()
    expense_service._repo.get_by_id_or_raise = AsyncMock(return_value=(mock_expense, []))
    expense_service._group_repo.get_member = AsyncMock(return_value=None)

    req = UpdateExpenseRequest(description="Hacked")
    with pytest.raises(ForbiddenError):
        await expense_service.update_expense("exp-1", req, updated_by_id="other-user")
