from __future__ import annotations

import abc
from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from modules.expense.models import (
    CreateExpenseRequest,
    Expense,
    ExpenseHistory,
    ExpenseORM,
    Split,
    SplitInput,
    SplitORM,
    SplitType,
    UpdateExpenseRequest,
)
from modules.expense.repository import ExpenseRepository
from modules.expense.strategies import SplitStrategyFactory
from modules.group.repository import GroupRepository
from shared.errors import DomainError, ForbiddenError, NotFoundError
from shared.events import ExpenseCreated, ExpenseSplitEvent, get_event_bus


class IExpenseService(abc.ABC):
    @abc.abstractmethod
    async def create_expense(self, group_id: str, request: CreateExpenseRequest) -> Expense: ...

    @abc.abstractmethod
    async def get_expense(self, expense_id: str) -> Expense: ...

    @abc.abstractmethod
    async def list_expenses(
        self, group_id: str, limit: int = 50, offset: int = 0
    ) -> list[Expense]: ...

    @abc.abstractmethod
    async def delete_expense(self, expense_id: str, deleted_by_id: str) -> None: ...

    @abc.abstractmethod
    async def update_expense(
        self, expense_id: str, request: UpdateExpenseRequest, updated_by_id: str
    ) -> Expense: ...


class ExpenseService(IExpenseService):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._repo = ExpenseRepository(session)
        self._group_repo = GroupRepository(session)
        self._bus = get_event_bus()

    async def create_expense(self, group_id: str, request: CreateExpenseRequest) -> Expense:
        # 1 & 2 & 3. Validate group and memberships
        group = await self._group_repo.get_by_id(group_id)
        if not group:
            raise NotFoundError("Group", group_id)

        all_users = set([request.paid_by_id] + request.participants)

        for user_id in all_users:
            if not await self._group_repo.is_member(group_id, user_id):
                raise DomainError(f"User {user_id} is not a member of the group")

        domain_splits = self._calculate_splits(
            request.split_type, request.amount, request.participants, request.splits
        )

        # 6. DB Insert
        orm_expense = ExpenseORM(
            group_id=group_id,
            paid_by_id=request.paid_by_id,
            amount=request.amount,
            description=request.description,
            split_type=request.split_type.value,
            notes=request.notes,
        )

        orm_splits = [
            SplitORM(
                user_id=ds.user_id,
                group_id=group_id,
                owed_amount=ds.owed_amount,
                percentage=ds.percentage,
                share=ds.share,
            )
            for ds in domain_splits
        ]

        # ExpenseRepository handles adding both to session
        # However, we need expense.id for splits. SQLAlchemy will populate it on flush.
        self._session.add(orm_expense)
        await self._session.flush()

        for orm_split in orm_splits:
            orm_split.expense_id = orm_expense.id
            self._session.add(orm_split)

        await self._session.flush()

        # 7. Map to domain
        domain_expense = Expense(
            id=orm_expense.id,
            group_id=group_id,
            currency=group.currency,
            paid_by_id=request.paid_by_id,
            amount=request.amount,
            description=request.description,
            split_type=request.split_type,
            created_at=orm_expense.created_at,
            notes=request.notes,
            splits=domain_splits,
        )

        # 8. Publish Event (Ideally after transaction commit,
        # but our unit of work commits in middleware/router)
        self._bus.publish(
            ExpenseCreated(
                expense_id=domain_expense.id,
                group_id=group_id,
                paid_by_id=domain_expense.paid_by_id,
                amount=domain_expense.amount,
                description=domain_expense.description,
                splits=[
                    ExpenseSplitEvent(user_id=s.user_id, owed_amount=s.owed_amount)
                    for s in domain_splits
                ],
            )
        )

        return domain_expense

    async def delete_expense(self, expense_id: str, deleted_by_id: str) -> None:
        expense, splits = await self._repo.get_by_id_or_raise(expense_id)
        if expense.deleted_at:
            raise NotFoundError("Expense", expense_id)

        # Verify deleted_by_id is paid_by_id or group admin
        if deleted_by_id != expense.paid_by_id:
            deleter = await self._group_repo.get_member(expense.group_id, deleted_by_id)
            if not deleter or deleter.role != "admin":
                raise ForbiddenError("Only the payer or a group admin can delete an expense")

        # In a real app we'd verify it has no settled splits
        await self._repo.soft_delete(expense_id)

    async def update_expense(
        self, expense_id: str, request: UpdateExpenseRequest, updated_by_id: str
    ) -> Expense:
        expense_orm, split_orms = await self._repo.get_by_id_or_raise(expense_id)
        if expense_orm.deleted_at:
            raise NotFoundError("Expense", expense_id)

        # Verify permissions: payer or group admin
        if updated_by_id != expense_orm.paid_by_id:
            updater = await self._group_repo.get_member(expense_orm.group_id, updated_by_id)
            if not updater or updater.role != "admin":
                raise ForbiddenError("Only the payer or a group admin can edit an expense")

        if request.paid_by_id is not None and request.paid_by_id != expense_orm.paid_by_id:
            is_member = await self._group_repo.is_member(expense_orm.group_id, request.paid_by_id)
            if not is_member:
                raise NotFoundError("User not in group", request.paid_by_id)
        amount = request.amount if request.amount is not None else expense_orm.amount
        if amount <= 0:
            raise DomainError("Expense amount must be greater than zero")
        participants = request.participants or [split.user_id for split in split_orms]
        split_type = request.split_type or SplitType(expense_orm.split_type)
        inputs = request.splits
        replace_splits = any(
            value is not None for value in (request.split_type, request.participants, inputs)
        )
        if not replace_splits and amount != expense_orm.amount:
            # Reapply the original rule so earlier rounding cannot grow with the new total.
            replace_splits = split_type != SplitType.EXACT
            if split_type in (SplitType.PERCENT, SplitType.SHARE):
                inputs = []
                for stored in split_orms:
                    weight = stored.percentage if split_type == SplitType.PERCENT else stored.share
                    if weight is None or weight <= 0:
                        raise DomainError("Provide the original split values to edit this amount")
                    inputs.append(SplitInput(user_id=stored.user_id, value=weight))
        if replace_splits:
            new_splits = self._calculate_splits(split_type, amount, participants, inputs)
            for user_id in participants:
                if not await self._group_repo.is_member(expense_orm.group_id, user_id):
                    raise DomainError(f"User {user_id} is not a member of the group")
            existing = {split.user_id: split for split in split_orms}
            updated_splits = []
            for split in new_splits:
                row = existing.pop(split.user_id, None)
                if row is None:
                    row = SplitORM(
                        expense_id=expense_id, group_id=expense_orm.group_id, user_id=split.user_id,
                    )
                    self._session.add(row)
                row.owed_amount = split.owed_amount
                row.percentage = split.percentage
                row.share = split.share
                updated_splits.append(row)
            for row in existing.values():
                await self._session.delete(row)
            split_orms = updated_splits
            expense_orm.split_type = split_type.value
        elif amount != expense_orm.amount:
            # Exact splits only have the original amounts as proportions.
            total = Decimal("0")
            for stored_split in split_orms[:-1]:
                stored_split.owed_amount = (
                    stored_split.owed_amount * amount / expense_orm.amount
                ).quantize(Decimal("0.0001"))
                total += stored_split.owed_amount
            split_orms[-1].owed_amount = amount - total
            if any(s.owed_amount < 0 for s in split_orms):
                raise DomainError("Amount is too small for these splits")
        expense_orm.amount = amount
        if request.description is not None:
            expense_orm.description = request.description
        if request.paid_by_id is not None:
            expense_orm.paid_by_id = request.paid_by_id
        if request.notes is not None:
            expense_orm.notes = request.notes

        await self._session.flush()
        group = await self._group_repo.get_by_id_or_raise(expense_orm.group_id)
        return self._map_to_domain(expense_orm, split_orms, group.currency)

    async def get_expense(self, expense_id: str) -> Expense:
        expense_orm, split_orms = await self._repo.get_by_id_or_raise(expense_id)
        if expense_orm.deleted_at:
            raise NotFoundError("Expense", expense_id)
        group = await self._group_repo.get_by_id_or_raise(expense_orm.group_id)
        return self._map_to_domain(expense_orm, split_orms, group.currency)

    async def history(
        self, group_id: str, limit: int, offset: int, search: str, paid_by_id: str | None
    ) -> ExpenseHistory:
        items = await self.list_expenses(group_id, limit, offset, search, paid_by_id)
        total, count, matching, payers = await self._repo.history_totals(
            group_id, search, paid_by_id
        )
        return ExpenseHistory(
            items=items,
            total_amount=total,
            total_count=count,
            matching_count=matching,
            payer_ids=payers,
        )

    async def list_expenses(
        self,
        group_id: str,
        limit: int = 50,
        offset: int = 0,
        search: str = "",
        paid_by_id: str | None = None,
    ) -> list[Expense]:
        # Verify group exists
        group = await self._group_repo.get_by_id(group_id)
        if not group:
            raise NotFoundError("Group", group_id)

        expenses_with_splits = await self._repo.list_by_group(
            group_id, limit, offset, search, paid_by_id
        )
        return [
            self._map_to_domain(expense, splits, group.currency)
            for expense, splits in expenses_with_splits
        ]

    @staticmethod
    def _calculate_splits(
        split_type: SplitType,
        amount: Decimal,
        participants: list[str],
        inputs: list[SplitInput] | None,
    ) -> list[Split]:
        if amount <= 0:
            raise DomainError("Expense amount must be greater than zero")
        participant_ids = set(participants)
        if len(participant_ids) < 2 or len(participant_ids) != len(participants):
            raise DomainError("Choose at least two distinct participants")
        if split_type != SplitType.EQUAL and inputs is not None:
            if len(inputs) != len(participants) or {s.user_id for s in inputs} != participant_ids:
                raise DomainError("Provide one split value for each participant")
        strategy = SplitStrategyFactory.get(split_type)
        strategy.validate(amount, participants, inputs)
        splits = strategy.calculate_splits(amount, participants, inputs)
        if sum(s.owed_amount for s in splits) != amount or any(s.owed_amount < 0 for s in splits):
            raise DomainError("Split amounts must be nonnegative and sum to the total")
        return splits

    @staticmethod
    def _map_to_domain(
        expense_orm: ExpenseORM, split_orms: Sequence[SplitORM], currency: str = "USD"
    ) -> Expense:
        splits = [Split.model_validate(s) for s in split_orms]
        return Expense(
            currency=currency,
            id=expense_orm.id,
            group_id=expense_orm.group_id,
            paid_by_id=expense_orm.paid_by_id,
            amount=expense_orm.amount,
            description=expense_orm.description,
            split_type=SplitType(expense_orm.split_type),
            created_at=expense_orm.created_at,
            notes=expense_orm.notes,
            splits=splits,
        )
