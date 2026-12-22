"""api/routes/health.py — GET /healthz endpoint."""

from __future__ import annotations

import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from shared.cache import get_redis
from shared.db.session import check_db_connection

router = APIRouter()
logger = logging.getLogger(__name__)


@router.get(
    "/healthz",
    summary="Health check",
    description="Returns application health including DB and Redis connectivity.",
    response_description="Health status object",
)
async def healthz() -> JSONResponse:
    """
    Kubernetes/Docker health probe endpoint.
    Returns 503 when the database is unavailable. Redis failure is degraded.
    """
    db_ok = await check_db_connection()

    redis_ok = False
    try:
        await get_redis().ping()
        redis_ok = True
    except RedisError:
        logger.warning("Redis health check failed")

    # DB is the critical service — return 200 if DB is OK (even without Redis)
    if db_ok:
        status = "ok" if redis_ok else "degraded"
        http_code = 200
    else:
        status = "error"
        http_code = 503

    return JSONResponse(
        status_code=http_code,
        content={
            "status": status,
            "services": {
                "database": "ok" if db_ok else "error",
                "redis": "ok" if redis_ok else "error",
            },
        },
    )
