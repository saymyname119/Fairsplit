"""Persist browser sessions with a fixed lifetime and renewable access."""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.user.models import BrowserSessionORM, User, UserORM
from shared.config import get_settings
from shared.errors import AuthenticationError

SESSION_LIFETIME = timedelta(days=7)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def start_session(
    db: AsyncSession, user: UserORM, previous_token: str | None, avatar_url: str | None
) -> str:
    now = datetime.now(UTC)
    await db.execute(delete(BrowserSessionORM).where(BrowserSessionORM.expires_at <= now))
    await end_session(db, previous_token)
    token = secrets.token_urlsafe(32)
    db.add(
        BrowserSessionORM(
            token_hash=token_hash(token),
            user_id=user.id,
            password_changed_at=user.password_changed_at,
            avatar_url=avatar_url,
            expires_at=now + SESSION_LIFETIME,
            access_expires_at=now + timedelta(minutes=get_settings().jwt_expiry_minutes),
        )
    )
    return token


async def session_user(db: AsyncSession, token: str, *, renew: bool = False) -> User:
    query = (
        select(BrowserSessionORM, UserORM)
        .join(UserORM, BrowserSessionORM.user_id == UserORM.id)
        .where(BrowserSessionORM.token_hash == token_hash(token))
    )
    if renew:
        query = query.with_for_update(of=BrowserSessionORM)
    match = (await db.execute(query)).one_or_none()
    if match is None:
        raise AuthenticationError("Browser session is unavailable")
    session, user = match
    now = datetime.now(UTC)
    if (
        now >= session.expires_at
        or not user.is_active
        or user.deleted_at
        or session.password_changed_at != user.password_changed_at
    ):
        raise AuthenticationError("Browser session is unavailable")
    if renew:
        if session.access_expires_at <= now + timedelta(minutes=5):
            session.access_expires_at = min(
                session.expires_at, now + timedelta(minutes=get_settings().jwt_expiry_minutes)
            )
    elif now >= session.access_expires_at:
        raise AuthenticationError("Browser session needs renewal")
    return User.model_validate(user).model_copy(update={"avatar_url": session.avatar_url})


async def end_session(db: AsyncSession, token: str | None) -> None:
    if token:
        await db.execute(
            delete(BrowserSessionORM).where(BrowserSessionORM.token_hash == token_hash(token))
        )
