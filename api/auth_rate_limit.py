"""Bound repeated credential requests per account using the shared Redis cache."""

import hashlib
import logging

from fastapi import HTTPException
from redis.exceptions import RedisError

from shared.cache import get_redis

logger = logging.getLogger(__name__)


async def limit_auth_requests(action: str, email: str, *, maximum: int) -> None:
    window = 900
    account = hashlib.sha256(email.strip().casefold().encode()).hexdigest()
    key = f"auth-attempts:{action}:{account}"
    try:
        async with get_redis().pipeline() as pipe:
            pipe.incr(key)
            pipe.expire(key, window, nx=True)
            count, _ = await pipe.execute()
    except RedisError:
        logger.warning("Authentication rate limiter unavailable")
        return
    if count > maximum:
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Try again in a few minutes.",
            headers={"Retry-After": str(window)},
        )
