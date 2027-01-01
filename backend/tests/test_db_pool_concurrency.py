"""Concurrent requests never freeze the event loop on an exhausted DB pool.

Drives the real app on ONE event loop with a tiny pool, more requests than
connections: a request that has to wait must let the others give theirs back.
"""
from __future__ import annotations

import asyncio
import contextlib
import gc
import uuid

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import me_activities
from app.db import session as db_session
from app.db.models import Activity
from app.main import app

REQUESTS = 10
LINE = '{"type":"LineString","coordinates":[[3.1,43.1],[3.2,43.2]]}'


@pytest.fixture
def small_pool(monkeypatch):
    """2 + 2 connections, and a pool timeout short enough for a failing test."""
    engine = create_engine(db_session.DATABASE_URL, pool_size=2, max_overflow=2, pool_timeout=1)
    monkeypatch.setattr(db_session, "SessionLocal", sessionmaker(autoflush=False, bind=engine))
    monkeypatch.setattr(db_session, "request_slots", asyncio.Semaphore(2), raising=False)
    monkeypatch.setattr("app.api.me_activities.stream_slots", asyncio.Semaphore(1), raising=False)
    yield engine.pool
    engine.dispose()


@pytest.fixture
def route_id(client, auth_headers) -> str:
    resp = client.post(
        "/routes", json={"name": "R", "visibility": "public", "geometry_geojson": LINE}, headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _get(
    path: str, headers: dict[str, str], pool, held: list[int],
    read_s: float = 0, stay_s: float = 60, leave_at_part: int = 0,
) -> int:
    """One GET straight on the ASGI app. ``held`` gets the number of connections
    out when the response starts; the client takes ``read_s`` to read each part
    and disconnects after ``stay_s``, or on receiving part ``leave_at_part``."""
    parts = 0
    status = 0
    gone = asyncio.Event()
    asyncio.get_running_loop().call_later(stay_s, gone.set)

    async def receive() -> dict:
        await gone.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        nonlocal status, parts
        if message["type"] == "http.response.start":
            status = message["status"]
            held.append(pool.checkedout())
        else:
            parts += 1
            if parts == leave_at_part:
                gone.set()
        with contextlib.suppress(TimeoutError):  # once gone, a server drops the writes
            await asyncio.wait_for(gone.wait(), read_s)

    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "client": ("127.0.0.1", 1), "server": ("test", 80),
    }
    try:
        await app(scope, receive, send)
    except Exception:  # the server error middleware re-raises after its 500
        return 500
    return status


async def _burst(path: str, headers: dict[str, str], pool, read_s: float = 0) -> list[int]:
    return await asyncio.gather(*[_get(path, headers, pool, [], read_s) for _ in range(REQUESTS)])


@pytest.mark.parametrize("path", [
    "/routes/{route}",  # async handler
    "/routes/{route}/gpx",
    "/routes/{route}/tags",
    "/share/{route}/og-image",  # awaits a thread while holding its session
    "/me/routes",
    "/me/notifications",
    "/me/activities/default-sport",  # plain def handler, session used by the auth first
    "/me/activities",  # opens its own sessions, streams the rows
])
def test_more_requests_than_connections_all_succeed(auth_headers, route_id, small_pool, path):
    statuses = asyncio.run(_burst(path.format(route=route_id), auth_headers, small_pool))
    assert statuses == [200] * REQUESTS


@pytest.fixture
def activities(client, auth_headers) -> None:
    """More rows than the middlewares read ahead of a stalled client."""
    user_id = client.get("/auth/me", headers=auth_headers).json()["user_id"]
    with db_session.SessionLocal() as db:
        db.add_all(
            Activity(id=str(uuid.uuid4()), user_id=user_id, provider="file", sport="gravel", geometry_geojson=LINE)
            for _ in range(10)
        )
        db.commit()


def test_slow_downloads_of_my_activities_do_not_freeze_the_others(auth_headers, activities, route_id, small_pool):
    """The rows are read while the client downloads, so the connection is held."""
    async def run() -> list[int]:
        slow = [_get("/me/activities", auth_headers, small_pool, [], read_s=0.1) for _ in range(REQUESTS)]
        fast = [_get(f"/routes/{route_id}", {}, small_pool, []) for _ in range(REQUESTS)]
        return await asyncio.gather(*slow, *fast)

    assert asyncio.run(run()) == [200] * (2 * REQUESTS)


def test_stalled_download_leaves_the_other_requests_alone_then_gives_its_connection_back(
    auth_headers, activities, route_id, small_pool, monkeypatch,
):
    monkeypatch.setattr("app.api.me_activities.STREAM_CHUNK_BYTES", 1)  # stall with rows left to read

    async def run() -> None:
        stalled = [
            asyncio.create_task(_get("/me/activities", auth_headers, small_pool, [], read_s=60, stay_s=2))
            for _ in range(REQUESTS)
        ]
        await asyncio.sleep(0.5)
        burst = _burst(f"/routes/{route_id}", {}, small_pool)
        assert await asyncio.wait_for(burst, 10) == [200] * REQUESTS
        assert small_pool.checkedout() == 1  # really stalled while reading rows
        await asyncio.wait_for(asyncio.gather(*stalled), 10)
        assert small_pool.checkedout() == 0

    gc.disable()  # the connection must not depend on the garbage collector
    try:
        asyncio.run(run())
    finally:
        gc.enable()


@pytest.mark.parametrize("leave_at_part", [1, 2, 4])
def test_interrupted_download_gives_its_connection_back_at_once(
    auth_headers, activities, small_pool, monkeypatch, leave_at_part,
):
    """Not when the garbage collector happens to run: two forgotten slots would
    make every other download wait."""
    monkeypatch.setattr(me_activities, "STREAM_CHUNK_BYTES", 1)

    async def run() -> None:
        for _ in range(3):
            await asyncio.wait_for(
                _get("/me/activities", auth_headers, small_pool, [], read_s=0.02, leave_at_part=leave_at_part), 10,
            )
            assert (me_activities.stream_slots._value, small_pool.checkedout()) == (1, 0)

    gc.disable()
    try:
        asyncio.run(run())
    finally:
        gc.enable()


@pytest.mark.parametrize(("module", "slots", "path"), [
    (db_session, "request_slots", "/routes/{route}"),
    (me_activities, "stream_slots", "/me/activities"),
])
def test_no_free_slot_in_time_is_a_503(auth_headers, route_id, small_pool, monkeypatch, module, slots, path):
    monkeypatch.setattr(module, slots, asyncio.Semaphore(0))
    monkeypatch.setattr(db_session, "_POOL_TIMEOUT", 0.05)
    status = asyncio.run(asyncio.wait_for(_get(path.format(route=route_id), auth_headers, small_pool, []), 10))
    assert status == 503


@pytest.mark.parametrize("path", ["/gpx/upload", "/imports/files"])
def test_an_upload_does_not_hold_a_slot(path):
    """Parsing and ingesting can last: only the authentication uses a session."""
    route = next(r for r in _api_routes(app.routes) if r.path == path)
    assert db_session.get_db not in {dep.call for dep in _dependants(route.dependant)}


def test_connection_is_back_before_the_response_is_sent(auth_headers, route_id, small_pool):
    held: list[int] = []
    assert asyncio.run(_get(f"/routes/{route_id}", auth_headers, small_pool, held)) == 200
    assert held == [0]


def _dependants(dependant):
    yield dependant
    for sub in dependant.dependencies:
        yield from _dependants(sub)


def _api_routes(routes):
    for route in routes:
        if hasattr(route, "dependant"):
            yield route
        inner = getattr(route, "original_router", None) or getattr(route, "router", None)
        if inner is not None:
            yield from _api_routes(inner.routes)


def test_every_handler_closes_its_session_before_the_response():
    """A new handler must keep ``Depends(get_db, scope="function")``."""
    scopes = {
        f"{sorted(route.methods)} {route.path}": dep.scope
        for route in _api_routes(app.routes)
        for dep in _dependants(route.dependant)
        if dep.call is db_session.get_db
    }
    assert len(scopes) > 50  # the walk really sees the API
    assert {path for path, scope in scopes.items() if scope != "function"} == set()


def test_fewer_request_slots_than_connections():
    """The rest is for code that opens its own short session on the event loop."""
    slots = db_session.request_slots._value + db_session.stream_slots._value
    assert slots < db_session.engine.pool.size() + db_session.engine.pool._max_overflow
