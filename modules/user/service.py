from __future__ import annotations

import abc
import asyncio
import secrets
from datetime import UTC, datetime, timedelta

import bcrypt
from jose import JWTError, jwt
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.user.models import (
    SESSION_VERSION,
    AuthTokens,
    CreateUserRequest,
    LoginRequest,
    RefreshTokenRequest,
    User,
    UserORM,
)
from modules.user.recovery import password_hash
from modules.user.repository import UserRepository
from shared.config import get_settings
from shared.errors import AuthenticationError, ConflictError


class IUserService(abc.ABC):
    """Facade for the User module."""

    @abc.abstractmethod
    async def create_user(self, request: CreateUserRequest) -> User: ...

    @abc.abstractmethod
    async def authenticate(self, request: LoginRequest) -> AuthTokens: ...

    @abc.abstractmethod
    async def refresh_token(self, request: RefreshTokenRequest) -> AuthTokens: ...

    @abc.abstractmethod
    async def get_user(self, user_id: str) -> User: ...

    @abc.abstractmethod
    async def sync_oauth_user(
        self, email: str, name: str, avatar_url: str | None = None
    ) -> tuple[User, AuthTokens]: ...


class UserService(IUserService):
    """Implementation of User module business logic."""

    def __init__(self, session: AsyncSession) -> None:
        self._repo = UserRepository(session)
        self._settings = get_settings()

    async def create_user(self, request: CreateUserRequest) -> User:
        if await self._repo.exists_by_email(request.email):
            raise ConflictError("Email already exists")

        hashed = await asyncio.to_thread(password_hash, request.password)
        orm_user = UserORM(
            email=request.email,
            name=request.name,
            hashed_password=hashed,
        )
        try:
            created = await self._repo.create(orm_user)
            return User.model_validate(created)
        except IntegrityError as err:
            raise ConflictError("Email already exists") from err

    async def authenticate(self, request: LoginRequest) -> AuthTokens:
        user = await self.verify_password(request)
        return self._generate_tokens(user.id, user.email)

    async def verify_password(self, request: LoginRequest) -> UserORM:
        user = await self._repo.get_by_email(request.email)
        if len(request.password.encode("utf-8")) > 72:
            raise AuthenticationError("Invalid email or password")
        if (
            not user
            or user.deleted_at
            or not await asyncio.to_thread(
                bcrypt.checkpw,
                request.password.encode("utf-8"),
                user.hashed_password.encode("utf-8"),
            )
        ):
            # Same error for not found and wrong password (no user enum)
            raise AuthenticationError("Invalid email or password")

        if not user.is_active:
            raise AuthenticationError("User account is disabled")

        return user

    async def refresh_token(self, request: RefreshTokenRequest) -> AuthTokens:
        try:
            payload = jwt.decode(
                request.refresh_token,
                self._settings.jwt_secret,
                algorithms=[self._settings.jwt_algorithm],
            )
            token_type = payload.get("type")
            if token_type != "refresh" or payload.get("session_version") != SESSION_VERSION:
                raise AuthenticationError("Invalid token type")

            user_id = payload.get("sub")
            email = payload.get("email")
            if not user_id or not email:
                raise AuthenticationError("Invalid token payload")

            user = await self._repo.get_by_id(user_id)
            if not user or not user.is_active or user.deleted_at:
                raise AuthenticationError("Account is unavailable")
            if (
                user.password_changed_at
                and payload.get("iat", 0) <= user.password_changed_at.timestamp()
            ):
                raise AuthenticationError("Password changed. Please sign in again.")
            return self._generate_tokens(user.id, user.email)
        except JWTError as err:
            raise AuthenticationError("Invalid or expired refresh token") from err

    async def get_user(self, user_id: str) -> User:
        orm_user = await self._repo.get_by_id_or_raise(user_id)
        return User.model_validate(orm_user)

    async def sync_oauth_user(
        self, email: str, name: str, avatar_url: str | None = None
    ) -> tuple[User, AuthTokens]:
        user = await self.get_verified_oauth_account(email, name)
        return User.model_validate(user), self._generate_tokens(user.id, user.email)

    async def get_verified_oauth_account(self, email: str, name: str) -> UserORM:
        """Sync an OAuth authenticated user (Google / Supabase) into local user_accounts."""
        user = await self._repo.get_by_email(email, for_update=True)
        now = datetime.now(UTC)
        if not user:
            hashed = await asyncio.to_thread(password_hash, secrets.token_urlsafe(32))
            orm_user = UserORM(
                email=email,
                name=name or email.split("@")[0],
                hashed_password=hashed,
                email_verified_at=now,
            )
            user = await self._repo.create(orm_user)
        elif not user.is_active or user.deleted_at:
            raise AuthenticationError("Account is unavailable")
        elif user.email_verified_at is None:
            # The provider verified this address. Invalidate unverified local credentials
            # before allowing the verified identity to claim the account.
            user.hashed_password = await asyncio.to_thread(password_hash, secrets.token_urlsafe(32))
            user.password_changed_at = now
            user.email_verified_at = now
            user.reset_token_hash = None
            user.reset_expires_at = None
            if name:
                user.name = name
            await self._repo.update(user)
        elif name and user.name != name:
            user.name = name
            await self._repo.update(user)

        if not user.is_active or user.deleted_at:
            raise AuthenticationError("Account is unavailable")
        return user

    def _generate_tokens(self, user_id: str, email: str) -> AuthTokens:
        now = datetime.now(UTC)

        access_exp = now + timedelta(minutes=self._settings.jwt_expiry_minutes)
        access_payload = {
            "sub": user_id,
            "email": email,
            "exp": access_exp,
            "type": "access",
            "session_version": SESSION_VERSION,
            "iat": now.timestamp(),
        }
        access_token = jwt.encode(
            access_payload, self._settings.jwt_secret, algorithm=self._settings.jwt_algorithm
        )

        refresh_exp = now + timedelta(days=7)  # Hardcoded 7 days for refresh
        refresh_payload = {
            "sub": user_id,
            "email": email,
            "exp": refresh_exp,
            "type": "refresh",
            "session_version": SESSION_VERSION,
            "iat": now.timestamp(),
        }
        refresh_token = jwt.encode(
            refresh_payload, self._settings.jwt_secret, algorithm=self._settings.jwt_algorithm
        )

        return AuthTokens(
            access_token=access_token,
            refresh_token=refresh_token,
            expires_in=self._settings.jwt_expiry_minutes * 60,
        )
