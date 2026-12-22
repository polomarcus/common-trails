"""GET /routes: light geometries, constant query count, cache always exact."""
import json
import threading

import pytest
from sqlalchemy import event, text

from app.db import session as db_session

# 200 points on a straight line, with elevation: simplifies to its two ends.
LINE = json.dumps({
    "type": "LineString",
    "coordinates": [[round(3.0 + i * 0.0001, 6), 43.0, 100 + i] for i in range(200)],
})


def _create(client, auth_headers, **over) -> dict:
    body = {"name": "Liste", "sport": "road", "visibility": "public", "geometry_geojson": LINE, **over}
    resp = client.post("/routes", json=body, headers=auth_headers)
    assert resp.status_code == 201
    return resp.json()


def _public(client, **headers) -> dict[str, dict]:
    resp = client.get("/routes", headers=headers)
    assert resp.status_code == 200
    return {r["id"]: r for r in resp.json()}


# Always through the module: test_db_pool_config reloads it, which replaces the
# engine the app uses.
@pytest.fixture
def statements():
    engine = db_session.engine
    seen: list[str] = []

    def record(conn, cursor, statement, *args):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    yield seen
    event.remove(engine, "before_cursor_execute", record)


def test_list_is_simplified_but_detail_is_complete(client, auth_headers):
    route = _create(client, auth_headers)
    listed = _public(client)[route["id"]]
    assert json.loads(listed["geometry_geojson"]) == {
        "type": "LineString", "coordinates": [[3.0, 43.0], [3.0199, 43.0]],
    }
    assert listed["center"] == [3.01, 43.0]
    detail = client.get(f"/routes/{route['id']}").json()
    assert json.loads(detail["geometry_geojson"]) == json.loads(LINE)


def test_cache_follows_every_change(client, auth_headers):
    """A route made private or deleted must leave the public list at once."""
    route_id = _create(client, auth_headers)["id"]
    assert route_id in _public(client)
    client.patch(f"/routes/{route_id}", json={"visibility": "private"}, headers=auth_headers)
    assert route_id not in _public(client)
    client.patch(f"/routes/{route_id}", json={"visibility": "public", "name": "Nouveau"}, headers=auth_headers)
    assert _public(client)[route_id]["name"] == "Nouveau"
    client.post(f"/routes/{route_id}/fork", json={}, headers=auth_headers)
    assert _public(client)[route_id]["fork_count"] == 1
    client.delete(f"/routes/{route_id}", headers=auth_headers)
    assert route_id not in _public(client)


def test_unchanged_list_costs_one_light_query(client, auth_headers, statements):
    _create(client, auth_headers)
    _public(client)
    statements.clear()
    _public(client)
    assert len(statements) == 1
    assert "geometry" not in statements[0]


def test_private_draft_does_not_rebuild_the_list(client, auth_headers, statements):
    _create(client, auth_headers)
    _public(client)
    _create(client, auth_headers, visibility="private")
    statements.clear()
    _public(client)
    assert len(statements) == 1


def test_waiting_for_the_list_holds_no_connection(client, auth_headers):
    """Queued requests of logged-in users must not drain the connection pool."""
    from app.api import routes

    engine = db_session.engine
    db = db_session.SessionLocal()
    db.execute(text("SELECT 1"))  # what authentication does
    before = engine.pool.checkedout()
    with routes._public_list_lock:
        waiter = threading.Thread(target=routes._get_public_list, args=(db,))
        waiter.start()
        waiter.join(timeout=0.5)
        assert waiter.is_alive()
        assert engine.pool.checkedout() == before - 1
    waiter.join(timeout=10)
    assert not waiter.is_alive()
    db.close()


def test_query_count_does_not_grow_with_routes(client, auth_headers, statements):
    for _ in range(5):
        _create(client, auth_headers)
    statements.clear()
    assert len(client.get("/routes?sport=road").json()) >= 5
    assert 1 <= len(statements) <= 4  # fingerprint, forks, versions, routes


def test_same_content_with_and_without_gzip(client, auth_headers):
    _create(client, auth_headers)
    zipped = client.get("/routes", headers={"Accept-Encoding": "gzip"})
    plain = client.get("/routes", headers={"Accept-Encoding": "identity"})
    assert zipped.headers["content-encoding"] == "gzip"
    assert "content-encoding" not in plain.headers
    assert zipped.json() == plain.json()
    assert "accept-encoding" in zipped.headers["vary"].lower()


def test_malformed_stored_geometry_does_not_break_the_list():
    from app.api.routes import _light_geometry

    for raw in ("not json", '{"type":"LineString","coordinates":[]}', '{"type":"LineString","coordinates":[[1,2]]}'):
        assert _light_geometry(raw) in (raw, '{"type":"LineString","coordinates":[]}')
    assert _light_geometry(None) is None


def test_filtered_list_comes_from_the_cached_one(client, auth_headers, statements):
    road = _create(client, auth_headers, name="Tour du LAC")["id"]
    gravel = _create(client, auth_headers, name="Crête", sport="gravel")["id"]
    _public(client)

    def ids(query: str) -> set[str]:
        resp = client.get(f"/routes?{query}")
        assert resp.status_code == 200
        return {r["id"] for r in resp.json()}

    statements.clear()
    assert road in ids("sport=road") and gravel not in ids("sport=road")
    assert road in ids("search=du lac") and gravel not in ids("search=du lac")
    # Not an empty set: the started app also holds demo routes.
    assert not {road, gravel} & ids("sport=gravel&search=du lac")
    assert not any("geometry" in statement for statement in statements)
