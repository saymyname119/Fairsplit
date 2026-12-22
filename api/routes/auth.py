from fastapi import APIRouter, Depends, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth_rate_limit import limit_auth_requests
from api.browser_auth import require_browser_origin, session_cookie_name, write_session_cookie
from modules.user import AuthTokens, LoginRequest, RefreshTokenRequest, User, UserService
from modules.user.browser_sessions import end_session, session_user, start_session
from modules.user.identity import verified_supabase_user
from modules.user.models import UserORM
from modules.user.recovery import request_reset, reset_password
from shared.db.session import get_db

router = APIRouter()


class OAuthSyncResponse(BaseModel):
    user: User
    tokens: AuthTokens


async def oauth_profile(credentials: HTTPAuthorizationCredentials) -> tuple[str, str, str | None]:
    identity = await verified_supabase_user(credentials.credentials)
    metadata = identity.get("user_metadata") or {}
    email = identity["email"]
    name = metadata.get("full_name") or metadata.get("name") or email.split("@")[0]
    avatar = metadata.get("avatar_url") or metadata.get("picture")
    return email, name, avatar if isinstance(avatar, str) else None


@router.post("/oauth-sync", response_model=OAuthSyncResponse)
async def oauth_sync(
    credentials: HTTPAuthorizationCredentials = Depends(HTTPBearer()),
    db: AsyncSession = Depends(get_db),
) -> OAuthSyncResponse:
    """
    Sync an OAuth user (Google / Supabase) into the local database
    and return FastAPI JWT tokens.
    """
    service = UserService(db)
    email, name, avatar = await oauth_profile(credentials)
    user, tokens = await service.sync_oauth_user(email, name)
    user = user.model_copy(update={"avatar_url": avatar})
    return OAuthSyncResponse(user=user, tokens=tokens)


@router.post("/login", response_model=AuthTokens)
async def login(
    request: LoginRequest,
    db: AsyncSession = Depends(get_db),
) -> AuthTokens:
    """Authenticate and get access/refresh tokens."""
    await limit_auth_requests("login", request.email, maximum=10)
    service = UserService(db)
    return await service.authenticate(request)


@router.post("/refresh", response_model=AuthTokens)
async def refresh(
    request: RefreshTokenRequest,
    db: AsyncSession = Depends(get_db),
) -> AuthTokens:
    """Refresh access token using a valid refresh token."""
    service = UserService(db)
    return await service.refresh_token(request)


async def issue_browser_session(
    request: Request,
    response: Response,
    db: AsyncSession,
    account: UserORM,
    avatar_url: str | None = None,
) -> User:
    token = await start_session(db, account, request.cookies.get(session_cookie_name()), avatar_url)
    await db.commit()
    write_session_cookie(response, token)
    return User.model_validate(account).model_copy(update={"avatar_url": avatar_url})


@router.post("/session/login", dependencies=[Depends(require_browser_origin)])
async def browser_login(
    payload: LoginRequest, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> User:
    await limit_auth_requests("login", payload.email, maximum=10)
    account = await UserService(db).verify_password(payload)
    return await issue_browser_session(request, response, db, account)


@router.post("/session/oauth", dependencies=[Depends(require_browser_origin)])
async def browser_oauth(
    request: Request,
    response: Response,
    credentials: HTTPAuthorizationCredentials = Depends(HTTPBearer()),
    db: AsyncSession = Depends(get_db),
) -> User:
    email, name, avatar = await oauth_profile(credentials)
    account = await UserService(db).get_verified_oauth_account(email, name)
    return await issue_browser_session(request, response, db, account, avatar)


@router.post("/session/refresh", dependencies=[Depends(require_browser_origin)])
async def browser_refresh(request: Request, db: AsyncSession = Depends(get_db)) -> User | None:
    token = request.cookies.get(session_cookie_name())
    if not token:
        return None
    user = await session_user(db, token, renew=True)
    await db.commit()
    return user


@router.post("/session/logout", dependencies=[Depends(require_browser_origin)], status_code=204)
async def browser_logout(
    request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> None:
    await end_session(db, request.cookies.get(session_cookie_name()))
    await db.commit()
    write_session_cookie(response)


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    password: str = Field(min_length=8, max_length=72)


@router.post("/forgot-password")
async def forgot_password(
    request: ForgotPasswordRequest, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    await limit_auth_requests("recovery", request.email, maximum=3)
    await request_reset(db, request.email)
    return {"message": "If an active account exists, a password reset link has been sent."}


@router.post("/reset-password")
async def complete_password_reset(
    request: ResetPasswordRequest, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    await reset_password(db, request.token, request.password)
    return {"message": "Password updated. Sign in with your new password."}
