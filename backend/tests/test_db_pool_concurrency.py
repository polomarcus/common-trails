"""Concurrent requests never freeze the event loop on an exhausted DB pool.

Drives the real app on ONE event loop with a tiny pool, more requests than
connections: a request that has to wait must let the others give theirs back.
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import session as db_session
from app.db.models import Activity
from app.main import app

REQUESTS = 10
LINE = '{"type":"LineString","coordinates":[[3.1,43.1],[3.2,43.2]]}'


@pytest.fixture
def small_pool(monkeypatch):
    """2 + 1 connections, and a pool timeout short enough for a failing test."""
    engine = create_engine(db_session.DATABASE_URL, pool_size=2, max_overflow=1, pool_timeout=1)
    monkeypatch.setattr(db_session, "SessionLocal", sessionmaker(autoflush=False, bind=engine))
    slots = asyncio.Semaphore(2)
    monkeypatch.setattr(db_session, "request_slots", slots, raising=False)
    monkeypatch.setattr("app.api.me_activities.request_slots", slots, raising=False)
    yield engine.pool
    engine.dispose()


@pytest.fixture
def route_id(client, auth_headers) -> str:
    resp = client.post(
        "/routes", json={"name": "R", "visibility": "public", "geometry_geojson": LINE}, headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _get(path: str, headers: dict[str, str], pool, held: list[int], read_s: float = 0) -> int:
    """One GET straight on the ASGI app. ``held`` gets the number of connections
    out when the response starts; the client takes ``read_s`` to read each part."""
    status = 0

    async def receive() -> dict:
        await asyncio.sleep(60)  # the client stays connected
        return {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
            held.append(pool.checkedout())
        await asyncio.sleep(read_s)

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


def test_slow_downloads_of_my_activities_do_not_freeze_the_others(client, auth_headers, route_id, small_pool):
    """The rows are read while the client downloads, so the connection is held."""
    user_id = client.get("/auth/me", headers=auth_headers).json()["user_id"]
    with db_session.SessionLocal() as db:
        db.add(Activity(id=str(uuid.uuid4()), user_id=user_id, provider="file", sport="gravel", geometry_geojson=LINE))
        db.commit()

    async def run() -> list[int]:
        slow = [_get("/me/activities", auth_headers, small_pool, [], read_s=0.1) for _ in range(REQUESTS)]
        fast = [_get(f"/routes/{route_id}", {}, small_pool, []) for _ in range(REQUESTS)]
        return await asyncio.gather(*slow, *fast)

    assert asyncio.run(run()) == [200] * (2 * REQUESTS)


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
    assert db_session.request_slots._value < db_session.engine.pool.size() + db_session.engine.pool._max_overflow
