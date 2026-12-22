from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from modules.group.models import GroupMemberORM, GroupORM
from modules.ledger.models import JournalORM, LedgerBalanceORM, LedgerStateORM, SettlementORM


class LedgerRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_group(self, group_id: str) -> LedgerStateORM:
        # Lock a stable row even when the group has no pair balances yet.
        await self._session.execute(
            insert(LedgerStateORM)
            .values(group_id=group_id, version=0)
            .on_conflict_do_nothing(index_elements=["group_id"])
        )
        result = await self._session.execute(
            select(LedgerStateORM)
            .where(LedgerStateORM.group_id == group_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one()

    async def version(self, group_id: str) -> int:
        result = await self._session.execute(
            select(LedgerStateORM.version).where(LedgerStateORM.group_id == group_id)
        )
        return result.scalar_one_or_none() or 0

    async def find_retry(self, group_id: str, key: str) -> SettlementORM | None:
        result = await self._session.execute(
            select(SettlementORM).where(
                SettlementORM.group_id == group_id, SettlementORM.idempotency_key == key
            )
        )
        return result.scalar_one_or_none()

    def journal(self, group_id: str, credit: str, debit: str, amount: Decimal, reason: str) -> None:
        if amount:
            self._session.add(
                JournalORM(
                    group_id=group_id,
                    credit_user_id=credit,
                    debit_user_id=debit,
                    amount=amount,
                    reason=reason,
                )
            )

    async def get_balance(
        self, group_id: str, creditor_id: str, debtor_id: str
    ) -> LedgerBalanceORM | None:
        stmt = select(LedgerBalanceORM).where(
            LedgerBalanceORM.group_id == group_id,
            LedgerBalanceORM.creditor_id == creditor_id,
            LedgerBalanceORM.debtor_id == debtor_id,
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_balance_for_update(
        self, group_id: str, creditor_id: str, debtor_id: str
    ) -> LedgerBalanceORM | None:
        stmt = (
            select(LedgerBalanceORM)
            .where(
                LedgerBalanceORM.group_id == group_id,
                LedgerBalanceORM.creditor_id == creditor_id,
                LedgerBalanceORM.debtor_id == debtor_id,
            )
            .with_for_update()
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_group_balances_for_update(self, group_id: str) -> Sequence[LedgerBalanceORM]:
        """
        Pessimistic row-level lock on ALL existing balance rows for a group.
        Ordered deterministically by (creditor_id, debtor_id) to eliminate deadlocks.
        """
        stmt = (
            select(LedgerBalanceORM)
            .where(LedgerBalanceORM.group_id == group_id)
            .order_by(LedgerBalanceORM.creditor_id, LedgerBalanceORM.debtor_id)
            .with_for_update()
        )
        result = await self._session.execute(stmt)
        return result.scalars().all()

    async def upsert_balance(
        self, group_id: str, creditor_id: str, debtor_id: str, amount_delta: Decimal
    ) -> LedgerBalanceORM:
        """
        Acquires row-level lock on the balance row and applies amount_delta.
        If row doesn't exist, inserts a new balance record.
        """
        balance = await self.get_balance_for_update(group_id, creditor_id, debtor_id)
        if balance:
            balance.net_amount += amount_delta
        else:
            balance = LedgerBalanceORM(
                group_id=group_id,
                creditor_id=creditor_id,
                debtor_id=debtor_id,
                net_amount=amount_delta,
            )
            self._session.add(balance)

        await self._session.flush()
        return balance

    async def get_group_balances(self, group_id: str) -> Sequence[LedgerBalanceORM]:
        stmt = (
            select(LedgerBalanceORM)
            .where(LedgerBalanceORM.group_id == group_id)
            .order_by(LedgerBalanceORM.creditor_id, LedgerBalanceORM.debtor_id)
        )
        result = await self._session.execute(stmt)
        return result.scalars().all()

    async def get_group_settlements(self, group_id: str) -> Sequence[SettlementORM]:
        """Fetch all settlement payments recorded in a group."""
        stmt = (
            select(SettlementORM)
            .where(SettlementORM.group_id == group_id)
            .order_by(SettlementORM.created_at)
        )
        result = await self._session.execute(stmt)
        return result.scalars().all()

    async def get_active_group_splits(self, group_id: str) -> list[tuple[str, str, Decimal]]:
        """
        Returns list of (payer_id, participant_user_id, owed_amount)
        for all non-deleted expenses in a group.
        Uses SQL JOIN to remain decoupled from expense module ORMs.
        """
        stmt = text("""
            SELECT e.paid_by_id, s.user_id, s.owed_amount
            FROM expense_splits s
            JOIN expense_expenses e ON s.expense_id = e.id
            WHERE e.group_id = :group_id AND e.deleted_at IS NULL
        """)
        result = await self._session.execute(stmt, {"group_id": group_id})
        return [(str(r[0]), str(r[1]), Decimal(str(r[2]))) for r in result.all()]

    async def record_settlement(self, settlement: SettlementORM) -> SettlementORM:
        self._session.add(settlement)
        await self._session.flush()
        return settlement

    async def get_user_balances(
        self, user_id: str, *, include_shared_groups: bool
    ) -> Sequence[tuple[LedgerBalanceORM, str]]:
        """Get all balance rows where the user is either creditor or debtor."""
        stmt = (
            select(LedgerBalanceORM, GroupORM.currency)
            .join(GroupORM, GroupORM.id == LedgerBalanceORM.group_id)
            .join(GroupMemberORM, GroupMemberORM.group_id == GroupORM.id)
            .where(
                GroupMemberORM.user_id == user_id,
                GroupORM.deleted_at.is_(None),
                (LedgerBalanceORM.creditor_id == user_id) | (LedgerBalanceORM.debtor_id == user_id),
            )
        )
        if not include_shared_groups:
            stmt = stmt.where(GroupORM.created_by_id == user_id)
        result = await self._session.execute(stmt)
        return result.tuples().all()

    async def has_outstanding_balance(self, group_id: str, user_id: str) -> bool:
        """Check if a user has any non-zero balances in a group."""
        stmt = (
            select(LedgerBalanceORM.id)
            .where(
                LedgerBalanceORM.group_id == group_id,
                (LedgerBalanceORM.creditor_id == user_id) | (LedgerBalanceORM.debtor_id == user_id),
                LedgerBalanceORM.net_amount != 0,
            )
            .limit(1)
        )
        result = await self._session.execute(stmt)
        return result.first() is not None
