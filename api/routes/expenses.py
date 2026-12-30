"""api/routes/expenses.py — Expense endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth_dependency import get_current_user
from api.group_access import require_member
from modules.expense import (
    CreateExpenseRequest,
    Expense,
    ExpenseHistory,
    ExpenseService,
    UpdateExpenseRequest,
)
from modules.ledger import LedgerService
from modules.ledger.repository import LedgerRepository
from shared.db.session import get_db
from shared.errors import NotFoundError
from shared.events import ExpenseCreated, ExpenseSplitEvent

router = APIRouter(dependencies=[Depends(require_member)])


@router.post(
    "/{group_id}/expenses",
    summary="Create an expense",
    status_code=201,
    response_model=Expense,
    responses={
        201: {"description": "Expense created, splits calculated, balances updated"},
        400: {"description": "Invalid expense data"},
        404: {"description": "Group or participant not found"},
        422: {"description": "Split amounts do not sum to total"},
    },
)
async def create_expense(
    group_id: str,
    request: CreateExpenseRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> Expense:
    """POST /groups/:id/expenses"""
    await LedgerRepository(db).lock_group(group_id)
    service = ExpenseService(db)
    expense = await service.create_expense(group_id, request)

    # Atomically update ledger balances in the same transaction
    ledger_service = LedgerService(db)
    await ledger_service.handle_expense_created(
        ExpenseCreated(
            expense_id=expense.id,
            group_id=group_id,
            paid_by_id=expense.paid_by_id,
            amount=expense.amount,
            description=expense.description,
            splits=[
                ExpenseSplitEvent(user_id=s.user_id, owed_amount=s.owed_amount)
                for s in expense.splits
            ],
        )
    )

    return expense


@router.get(
    "/{group_id}/expenses",
    summary="List expenses for a group",
    response_model=list[Expense],
    responses={
        200: {"description": "Paginated list of expenses"},
        404: {"description": "Group not found"},
    },
)
async def list_expenses(
    group_id: str,
    limit: int = 50,
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> list[Expense]:
    """GET /groups/:id/expenses — paginated, newest first."""
    service = ExpenseService(db)
    return await service.list_expenses(group_id, limit, offset)


@router.get("/{group_id}/expenses/history", summary="Search group expenses with spending totals")
async def expense_history(
    group_id: str,
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    search: str = Query("", max_length=500),
    paid_by_id: str | None = Query(None, max_length=36),
    db: AsyncSession = Depends(get_db),
) -> ExpenseHistory:
    """Search affects the page and matching count. Spending and payers cover the whole group."""
    return await ExpenseService(db).history(group_id, limit, offset, search.strip(), paid_by_id)


@router.get(
    "/{group_id}/expenses/{expense_id}",
    summary="Get a single expense",
    response_model=Expense,
    responses={
        200: {"description": "Expense with splits"},
        404: {"description": "Expense not found"},
    },
)
async def get_expense(
    group_id: str,
    expense_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> Expense:
    """GET /groups/:id/expenses/:expense_id"""
    service = ExpenseService(db)
    expense = await service.get_expense(expense_id)
    if expense.group_id != group_id:
        raise NotFoundError("Expense", expense_id)
    return expense


@router.delete(
    "/{group_id}/expenses/{expense_id}",
    summary="Delete (soft) an expense",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        204: {"description": "Expense deleted"},
        403: {"description": "Not authorized to delete this expense"},
        404: {"description": "Expense not found"},
    },
)
async def delete_expense(
    group_id: str,
    expense_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> None:
    """DELETE /groups/:id/expenses/:id"""
    user_id = current_user.get("user_id") or current_user.get("sub", "")
    await LedgerRepository(db).lock_group(group_id)
    service = ExpenseService(db)
    existing = await service.get_expense(expense_id)
    if existing.group_id != group_id:
        raise NotFoundError("Expense", expense_id)
    await service.delete_expense(expense_id, user_id)

    # Recalculate group balances under row-level locks
    ledger_service = LedgerService(db)
    await ledger_service.recalculate_group_balances(group_id)


@router.patch(
    "/{group_id}/expenses/{expense_id}",
    summary="Update an expense",
    response_model=Expense,
    responses={
        200: {"description": "Expense updated"},
        403: {"description": "Not authorized to update this expense"},
        404: {"description": "Expense not found"},
    },
)
async def update_expense(
    group_id: str,
    expense_id: str,
    request: UpdateExpenseRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> Expense:
    """PATCH /groups/:id/expenses/:expense_id"""
    user_id = current_user.get("user_id") or current_user.get("sub", "")
    await LedgerRepository(db).lock_group(group_id)
    service = ExpenseService(db)
    existing = await service.get_expense(expense_id)
    if existing.group_id != group_id:
        raise NotFoundError("Expense", expense_id)
    expense = await service.update_expense(expense_id, request, user_id)

    # Recalculate group balances under row-level locks
    ledger_service = LedgerService(db)
    await ledger_service.recalculate_group_balances(group_id)

    return expense
