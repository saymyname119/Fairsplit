"""Cookie policy and origin validation for first-party browser requests."""

from fastapi import Request, Response

from modules.user.browser_sessions import SESSION_LIFETIME
from shared.config import get_settings
from shared.errors import ForbiddenError


def session_cookie_name() -> str:
    return "__Host-fairsplit_session" if get_settings().is_production else "fairsplit_session"


def require_browser_origin(request: Request) -> None:
    if request.headers.get("origin") != get_settings().app_base_url.rstrip("/"):
        raise ForbiddenError("This browser request must come from FairSplit")


def write_session_cookie(response: Response, token: str = "") -> None:
    response.set_cookie(
        session_cookie_name(),
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()) if token else 0,
        path="/",
        secure=get_settings().is_production,
        httponly=True,
        samesite="lax",
    )
