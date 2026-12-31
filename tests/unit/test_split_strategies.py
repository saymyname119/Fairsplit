from decimal import Decimal

import pytest
from pydantic import ValidationError

from modules.expense.models import CreateExpenseRequest, SplitInput, SplitType, UpdateExpenseRequest
from modules.expense.service import ExpenseService
from modules.expense.strategies import SplitStrategyFactory
from shared.errors import DomainError


@pytest.mark.parametrize("kind", [SplitType.EQUAL, SplitType.PERCENT])
def test_lightweight_split_never_assigns_a_negative_remainder(kind):
    people = ["a", "b", "c", "d"]
    inputs = [SplitInput(user_id=p, value=Decimal(25)) for p in people]
    splits = ExpenseService._calculate_splits(
        kind, Decimal("0.0002"), people, None if kind == SplitType.EQUAL else inputs
    )
    assert [s.owed_amount for s in splits] == [0, 0, Decimal("0.0001"), Decimal("0.0001")]


@pytest.mark.parametrize("amount", ["0.00001", "1.00009", "1000000000000000"])
def test_expense_request_rejects_unrepresentable_amounts(amount):
    with pytest.raises(ValidationError):
        CreateExpenseRequest(
            paid_by_id="a", amount=amount, description="Lunch", split_type="equal",
            participants=["a", "b"],
        )
    with pytest.raises(ValidationError):
        UpdateExpenseRequest(amount=amount)


@pytest.mark.parametrize("kind", [SplitType.EXACT, SplitType.PERCENT])
def test_split_inputs_must_fit_storage_precision(kind):
    inputs = [
        SplitInput(user_id="a", value=Decimal("0.00001")),
        SplitInput(user_id="b", value=Decimal("99.99999")),
    ]
    with pytest.raises(DomainError):
        ExpenseService._calculate_splits(kind, Decimal("100"), ["a", "b"], inputs)


def test_equal_split_strategy():
    strategy = SplitStrategyFactory.get(SplitType.EQUAL)

    # Test 3 participants, $30 -> 10, 10, 10
    splits = strategy.calculate_splits(Decimal("30.00"), ["u1", "u2", "u3"], None)
    assert len(splits) == 3
    assert all(s.owed_amount == Decimal("10.0000") for s in splits)
    assert sum(s.owed_amount for s in splits) == Decimal("30.00")

    # Test rounding: $10, 3 participants -> 3.3333, 3.3333, 3.3334
    splits = strategy.calculate_splits(Decimal("10.00"), ["u1", "u2", "u3"], None)
    assert splits[0].owed_amount == Decimal("3.3333")
    assert splits[1].owed_amount == Decimal("3.3333")
    assert splits[2].owed_amount == Decimal("3.3334")
    assert sum(s.owed_amount for s in splits) == Decimal("10.00")

    # Validation
    with pytest.raises(DomainError):
        strategy.validate(Decimal("10.00"), ["u1"], None)


def test_percent_split_strategy():
    strategy = SplitStrategyFactory.get(SplitType.PERCENT)

    # Test 100% split correctly
    inputs = [
        SplitInput(user_id="u1", value=Decimal("50")),
        SplitInput(user_id="u2", value=Decimal("30")),
        SplitInput(user_id="u3", value=Decimal("20")),
    ]
    splits = strategy.calculate_splits(Decimal("100.00"), ["u1", "u2", "u3"], inputs)
    assert splits[0].owed_amount == Decimal("50.0000")
    assert splits[1].owed_amount == Decimal("30.0000")
    assert splits[2].owed_amount == Decimal("20.0000")
    assert sum(s.owed_amount for s in splits) == Decimal("100.00")

    # Validation - does not sum to 100
    bad_inputs = [
        SplitInput(user_id="u1", value=Decimal("50")),
        SplitInput(user_id="u2", value=Decimal("30")),
        SplitInput(user_id="u3", value=Decimal("21")),
    ]
    with pytest.raises(DomainError, match="must sum to 100"):
        strategy.validate(Decimal("100.00"), ["u1", "u2", "u3"], bad_inputs)


def test_exact_split_strategy():
    strategy = SplitStrategyFactory.get(SplitType.EXACT)

    inputs = [
        SplitInput(user_id="u1", value=Decimal("15")),
        SplitInput(user_id="u2", value=Decimal("10")),
        SplitInput(user_id="u3", value=Decimal("5")),
    ]
    splits = strategy.calculate_splits(Decimal("30.00"), ["u1", "u2", "u3"], inputs)
    assert sum(s.owed_amount for s in splits) == Decimal("30.00")

    # Validation - sums wrong
    bad_inputs = [
        SplitInput(user_id="u1", value=Decimal("15")),
        SplitInput(user_id="u2", value=Decimal("10")),
        SplitInput(user_id="u3", value=Decimal("4")),
    ]
    with pytest.raises(DomainError, match="sum to 29"):
        strategy.validate(Decimal("30.00"), ["u1", "u2", "u3"], bad_inputs)
