from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import ColumnElement, and_, func, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession

from modules.expense.models import ExpenseORM, SplitORM
from shared.errors import NotFoundError


def _active_in(group_id: str) -> ColumnElement[bool]:
    return and_(ExpenseORM.group_id == group_id, ExpenseORM.deleted_at.is_(None))


def _matches(search: str, paid_by_id: str | None) -> ColumnElement[bool]:
    conditions: list[ColumnElement[bool]] = []
    if search:
        conditions.append(ExpenseORM.description.icontains(search, autoescape=True))
    if paid_by_id:
        conditions.append(ExpenseORM.paid_by_id == paid_by_id)
    return and_(true(), *conditions)


class ExpenseRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create_expense(self, expense: ExpenseORM, splits: list[SplitORM]) -> ExpenseORM:
        self._session.add(expense)
        self._session.add_all(splits)
        await self._session.flush()
        return expense

    async def get_by_id(self, expense_id: str) -> ExpenseORM | None:
        stmt = select(ExpenseORM).where(ExpenseORM.id == expense_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_id_with_splits(
        self, expense_id: str
    ) -> tuple[ExpenseORM | None, Sequence[SplitORM]]:
        stmt = select(ExpenseORM).where(ExpenseORM.id == expense_id)
        result = await self._session.execute(stmt)
        expense = result.scalar_one_or_none()

        if not expense:
            return None, []

        split_stmt = select(SplitORM).where(SplitORM.expense_id == expense_id)
        split_result = await self._session.execute(split_stmt)
        splits = split_result.scalars().all()

        return expense, splits

    async def get_by_id_or_raise(self, expense_id: str) -> tuple[ExpenseORM, Sequence[SplitORM]]:
        expense, splits = await self.get_by_id_with_splits(expense_id)
        if not expense:
            raise NotFoundError("Expense", expense_id)
        return expense, splits

    async def soft_delete(self, expense_id: str) -> None:
        stmt = (
            update(ExpenseORM)
            .where(ExpenseORM.id == expense_id)
            .values(deleted_at=datetime.now(UTC))
        )
        await self._session.execute(stmt)

    async def history_totals(
        self, group_id: str, search: str, paid_by_id: str | None
    ) -> tuple[Decimal, int, int, list[str]]:
        # Aggregate expenses before joining any splits so each expense is counted once.
        stmt = select(
            func.sum(ExpenseORM.amount),
            func.count(),
            func.count().filter(_matches(search, paid_by_id)),
            func.array_agg(ExpenseORM.paid_by_id.distinct()),
        ).where(_active_in(group_id))
        total, count, matching, payers = (await self._session.execute(stmt)).one()
        return total or Decimal(0), count, matching, sorted(payers or [])

    async def list_by_group(
        self,
        group_id: str,
        limit: int = 50,
        offset: int = 0,
        search: str = "",
        paid_by_id: str | None = None,
    ) -> list[tuple[ExpenseORM, list[SplitORM]]]:
        """
        Return paginated expenses for a group, ordered by newest first.
        Each item is a tuple of (expense, splits).
        """
        # Fetch expenses (excluding soft-deleted)
        expense_stmt = (
            select(ExpenseORM)
            .where(_active_in(group_id), _matches(search, paid_by_id))
            .order_by(ExpenseORM.created_at.desc(), ExpenseORM.id.desc())
            .limit(limit)
            .offset(offset)
        )
        result = await self._session.execute(expense_stmt)
        expenses = result.scalars().all()

        if not expenses:
            return []

        # Batch-load splits for all returned expenses
        expense_ids = [e.id for e in expenses]
        split_stmt = select(SplitORM).where(SplitORM.expense_id.in_(expense_ids))
        split_result = await self._session.execute(split_stmt)
        all_splits = split_result.scalars().all()

        # Group splits by expense_id
        splits_by_expense: dict[str, list[SplitORM]] = {}
        for s in all_splits:
            splits_by_expense.setdefault(s.expense_id, []).append(s)

        return [(e, splits_by_expense.get(e.id, [])) for e in expenses]
