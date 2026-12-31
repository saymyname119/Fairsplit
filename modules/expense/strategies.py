from __future__ import annotations

import abc
from decimal import Decimal

from modules.expense.models import Split, SplitInput, SplitType
from shared.errors import DomainError


def allocate_units(total: Decimal, weights: dict[str, Decimal]) -> dict[str, Decimal]:
    """Allocate 0.0001 units. Equal remainders favor later entries in the supplied order."""
    units = int(total * 10_000)
    integer_weights = {user: int(value * 10_000) for user, value in weights.items()}
    denominator = sum(integer_weights.values())
    if denominator <= 0:
        raise DomainError("Split weights must have a positive total")
    shares = {
        user: divmod(units * weight, denominator)
        for user, weight in integer_weights.items()
    }
    remaining = units - sum(whole for whole, _ in shares.values())
    ranked = sorted(reversed(shares), key=lambda user: shares[user][1], reverse=True)
    extra = set(ranked[:remaining])
    return {
        user: Decimal(whole + int(user in extra)) / 10_000
        for user, (whole, _) in shares.items()
    }


class ISplitStrategy(abc.ABC):
    @abc.abstractmethod
    def calculate_splits(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> list[Split]:
        pass

    @abc.abstractmethod
    def validate(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> None:
        pass


class EqualSplitStrategy(ISplitStrategy):
    def validate(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> None:
        if len(participants) < 2:
            raise DomainError("At least 2 participants required for equal split")

    def calculate_splits(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> list[Split]:
        amounts = allocate_units(total, dict.fromkeys(participants, Decimal(1)))
        return [Split(user_id=user, owed_amount=amounts[user]) for user in participants]


class PercentSplitStrategy(ISplitStrategy):
    def validate(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> None:
        if not inputs or len(inputs) != len(participants):
            raise DomainError("Percent split requires inputs for all participants")

        total_percent = sum(inp.value for inp in inputs)
        if total_percent != Decimal("100.0000") and total_percent != Decimal("100"):
            raise DomainError(f"Percentages must sum to 100, got {total_percent}")

        for inp in inputs:
            if not (0 < inp.value < 100):
                raise DomainError("Each percentage must be between 0 and 100")
            if inp.value != round(inp.value, 4):
                raise DomainError("Percentages support up to four decimal places")

    def calculate_splits(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> list[Split]:
        percentages = {inp.user_id: inp.value for inp in inputs or []}
        amounts = allocate_units(total, {user: percentages[user] for user in participants})
        return [
            Split(user_id=user, owed_amount=amounts[user], percentage=percentages[user])
            for user in participants
        ]


class ExactSplitStrategy(ISplitStrategy):
    def validate(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> None:
        if not inputs or len(inputs) != len(participants):
            raise DomainError("Exact split requires inputs for all participants")

        total_exact = sum(inp.value for inp in inputs)
        if total_exact != total:
            raise DomainError(f"Exact amounts sum to {total_exact}, expected {total}")

        for inp in inputs:
            if inp.value <= 0:
                raise DomainError("Split amounts must be positive")
            if inp.value != round(inp.value, 4):
                raise DomainError("Exact splits support up to four decimal places")

    def calculate_splits(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> list[Split]:
        splits = []
        inputs_by_user = {inp.user_id: inp for inp in inputs}  # type: ignore

        for user_id in participants:
            amount = inputs_by_user[user_id].value
            splits.append(Split(user_id=user_id, owed_amount=amount))

        return splits


class ShareSplitStrategy(ISplitStrategy):
    def validate(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> None:
        if not inputs or len(inputs) != len(participants):
            raise DomainError("Share split requires a weight for each participant")
        if any(item.value >= 10**15 or item.value != round(item.value, 4) for item in inputs):
            raise DomainError("Share weights must fit up to 15 whole digits and 4 decimal places")

    def calculate_splits(
        self, total: Decimal, participants: list[str], inputs: list[SplitInput] | None
    ) -> list[Split]:
        weights = {item.user_id: item.value for item in inputs or []}
        # Preserve the existing user-ID tie-break for weighted splits.
        ordered = {user: weights[user] for user in sorted(participants, reverse=True)}
        amounts = allocate_units(total, ordered)
        return [
            Split(
                user_id=user_id,
                owed_amount=amounts[user_id],
                share=weights[user_id],
            )
            for user_id in participants
        ]


class SplitStrategyFactory:
    _strategies = {
        SplitType.EQUAL: EqualSplitStrategy(),
        SplitType.PERCENT: PercentSplitStrategy(),
        SplitType.EXACT: ExactSplitStrategy(),
        SplitType.SHARE: ShareSplitStrategy(),
    }

    @classmethod
    def get(cls, split_type: SplitType) -> ISplitStrategy:
        return cls._strategies[split_type]
