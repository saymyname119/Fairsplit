import pytest_asyncio

from shared.cache import close_redis


@pytest_asyncio.fixture
async def redis_lifecycle():
    yield
    await close_redis()
