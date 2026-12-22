"""Authorization for requests scoped to an active group."""

from typing import Any

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth_dependency import get_current_user
from modules.group.models import GroupMemberORM
from modules.group.repository import GroupRepository
from shared.db.session import get_db
from shared.errors import ForbiddenError


async def require_member(
    group_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> GroupMemberORM:
    member = await GroupRepository(db).get_accessible_member(
        group_id, current_user["user_id"], bool(current_user.get("email_verified"))
    )
    if member is None:
        raise ForbiddenError("Group membership and email verification are required")
    return member
