"""
api/auth_dependency.py
───────────────────────
Reusable FastAPI dependency for JWT-based authentication.

Usage in a route:
    from api.auth_dependency import get_current_user

    @router.post("/")
    async def create(current_user: dict = Depends(get_current_user)):
        user_id = current_user["user_id"]
        ...

Design notes:
  - Validates account state and password-change time on every authenticated request
    so disabled accounts and sessions revoked by password recovery stop working.
  - If a route needs the full User object (rare), it can call UserService.get_user()
    with the user_id from the dict.
  - OAuth2PasswordBearer tells Swagger UI to show the "Authorize" button, making
    manual API testing easy.
"""

from __future__ import annotations

from typing import Any

from fastapi import Depends, Request
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt
from sqlalchemy.ext.asyncio import AsyncSession

from api.browser_auth import require_browser_origin, session_cookie_name
from modules.user.browser_sessions import session_user
from modules.user.models import SESSION_VERSION
from modules.user.repository import UserRepository
from shared.config import get_settings
from shared.db.session import get_db
from shared.errors import AuthenticationError, ForbiddenError

# tokenUrl tells Swagger UI where to send the login request for the "Authorize" flow.
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=False)


async def get_current_user(
    request: Request,
    token: str | None = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """
    Authenticate an API bearer token or a first-party browser session.

    Returns
    -------
    dict with keys: user_id, email

    Raises
    ------
    AuthenticationError (401) if the token is missing, expired, or invalid.
    """
    if token is None:
        cookie = request.cookies.get(session_cookie_name())
        if not cookie:
            raise AuthenticationError("Sign in to continue")
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            require_browser_origin(request)
        browser_user = await session_user(db, cookie)
        return {
            "user_id": browser_user.id,
            "email": browser_user.email,
            "email_verified": browser_user.email_verified_at is not None,
        }

    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[settings.jwt_algorithm],
        )
        token_type = payload.get("type")
        if token_type != "access" or payload.get("session_version") != SESSION_VERSION:
            raise AuthenticationError("Invalid token type — expected access token")

        user_id: str | None = payload.get("sub")
        email: str | None = payload.get("email")

        if not user_id or not email:
            raise AuthenticationError("Invalid token payload")

        user = await UserRepository(db).get_by_id(user_id)
        if not user or not user.is_active or user.deleted_at:
            raise AuthenticationError("Account is unavailable")
        if (
            user.password_changed_at
            and payload.get("iat", 0) <= user.password_changed_at.timestamp()
        ):
            raise AuthenticationError("Password changed. Please sign in again.")
        return {
            "user_id": user_id,
            "email": user.email,
            "email_verified": user.email_verified_at is not None,
        }

    except JWTError as err:
        raise AuthenticationError("Invalid or expired token") from err


async def require_self(
    user_id: str, current_user: dict[str, Any] = Depends(get_current_user)
) -> dict[str, Any]:
    if current_user["user_id"] != user_id:
        raise ForbiddenError("You can only access your own account")
    return current_user
