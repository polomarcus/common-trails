"""Database session factory.

Connection pool config is read from env vars at import time so prod
(Cloud SQL db-f1-micro, hard cap of 25 concurrent connections, 3
reserved for superuser, leaving 22 for clients) can run a tighter pool
than local dev. Defaults preserve the historical 20+10=30 behavior so
docker-compose runs unchanged.

For prod with max_instances >= 2:
  DB_POOL_SIZE=5
  DB_MAX_OVERFLOW=3
→ each backend uses at most 8 connections; 2 instances = 16 total,
   leaving ~6 for Cloud SQL proxy, admin sessions, and migrations.

A synchronous checkout made on the event loop must never wait for a connection
that only the event loop can give back: the whole server would freeze until
the pool timeout. Hence the slots: whatever keeps a connection across an
``await`` queues for one without blocking the loop, and there are fewer slots
than connections (the rest is for code opening its own short ``SessionLocal()``).
"""
import asyncio
import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://postgres:postgres@localhost:5487/common_trails",
)

# Pool sizing — see module docstring for the Cloud SQL db-f1-micro math
_POOL_SIZE = int(os.environ.get("DB_POOL_SIZE", "20"))
_MAX_OVERFLOW = int(os.environ.get("DB_MAX_OVERFLOW", "10"))
_POOL_TIMEOUT = int(os.environ.get("DB_POOL_TIMEOUT", "30"))
_POOL_RECYCLE = int(os.environ.get("DB_POOL_RECYCLE", "1800"))

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=_POOL_SIZE,
    max_overflow=_MAX_OVERFLOW,
    pool_recycle=_POOL_RECYCLE,
    pool_timeout=_POOL_TIMEOUT,
    # Errors go to the logs and to Sentry: not with the title of a ride or its trace.
    hide_parameters=True,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


# See module docstring. Responses that read the database while the client
# downloads have their own slots: slow clients must not starve the other requests.
request_slots = asyncio.Semaphore(_POOL_SIZE)
stream_slots = asyncio.Semaphore(max(1, _MAX_OVERFLOW - 1))


@asynccontextmanager
async def take_slot(slots: asyncio.Semaphore) -> AsyncGenerator[None]:
    """Queue for a slot without blocking the loop; 503 when none frees up
    within the pool timeout."""
    try:
        await asyncio.wait_for(slots.acquire(), _POOL_TIMEOUT)
    except TimeoutError as exc:
        raise HTTPException(503, "Service occupé, réessayez.", headers={"Retry-After": "10"}) from exc
    try:
        yield
    finally:
        slots.release()


async def get_db() -> AsyncGenerator[Session]:
    """FastAPI dependency — yields a DB session and closes it after.

    Always ``Depends(get_db, scope="function")``: the connection and the slot
    are given back before the response is sent, not after a slow client has
    read it.
    """
    async with take_slot(request_slots):
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()


def check_db_connection() -> bool:
    """Returns True if database is reachable."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


# Register the "Ma heatmap" file ORM hook (after_flush/after_commit on every
# Session) wherever a session can be created — API, worker AND Cloud Run Jobs
# (which never import app.main). Imported last: it only needs sqlalchemy here.
import app.services.my_heatmap_files  # noqa: E402,F401
