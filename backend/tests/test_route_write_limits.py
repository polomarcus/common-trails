"""What one account can store on routes, and on other people's routes."""
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.api import routes
from app.db import session as db_session
from app.db.models import Route, RouteAnnotation

LINE = json.dumps(
    {"type": "LineString", "coordinates": [[3.0, 43.0, 100], [3.1, 43.1, None], [3.2, 43.2]]}, separators=(",", ":"),
)
LONGER = LINE.replace("43.2]", "43.25]")
TOO_MANY = json.dumps({"type": "LineString", "coordinates": [[3, 43]] * (routes.MAX_COORDS + 1)})


@pytest.fixture
def other_headers(client) -> dict[str, str]:
    name = f"other_{uuid.uuid4().hex[:8]}"
    resp = client.post("/auth/register", json={
        "email": f"{name}@example.com", "password": "testpass123", "username": name,
    })
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _create(client, headers, **over):
    # Public: other accounts read it, and the list shows it.
    body = {"name": "R", "visibility": "public", "geometry_geojson": LINE, **over}
    return client.post("/routes", json=body, headers=headers)


def _route_id(client, headers, **over) -> str:
    resp = _create(client, headers, **over)
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


# Every endpoint that stores a geometry: (method, path, body without geometry).
WRITES = [
    ("POST", "/routes", {"name": "R"}),
    ("PUT", "/routes/{id}", {"name": "R"}),
    ("POST", "/routes/{id}/versions", {}),
    ("POST", "/routes/{id}/suggestions", {"title": "S"}),
    ("PUT", "/me/drafts/{id}", {"name": "D"}),
    ("PUT", "/me/drafts/{new}", {"name": "D"}),
]


def _write(client, headers, write, geometry):
    method, path, body = write
    path = path.replace("{new}", str(uuid.uuid4()))
    if "{id}" in path:
        path = path.replace("{id}", _route_id(client, headers))
    return client.request(method, path, json={**body, "geometry_geojson": geometry}, headers=headers)


@pytest.mark.parametrize("write", WRITES, ids=lambda w: f"{w[0]} {w[1]}")
class TestEveryWriteIsValidated:
    def test_valid_geometry_is_accepted(self, client, auth_headers, write):
        assert _write(client, auth_headers, write, LINE).status_code in (200, 201)

    def test_too_many_points(self, client, auth_headers, write):
        assert _write(client, auth_headers, write, TOO_MANY).status_code == 400

    def test_oversized_text(self, client, auth_headers, write):
        padded = LINE[:-1] + " " * 3_000_000 + "}"
        assert _write(client, auth_headers, write, padded).status_code == 422


@pytest.mark.parametrize("geometry", [
    "not json",
    "[" * 200_000,
    "[1, 2]",
    '{"type": "Polygon", "coordinates": []}',
    '{"type": ["LineString"], "coordinates": []}',
    '{"type": "LineString", "coordinates": 5}',
    '{"type": "LineString", "coordinates": [5]}',
    '{"type": "MultiLineString", "coordinates": [5]}',
    '{"type": "LineString", "coordinates": [["a", "b"]]}',
    '{"type": "LineString", "coordinates": [[NaN, 43]]}',
    '{"type": "LineString", "coordinates": [[3, 43, Infinity]]}',
    '{"type": "LineString", "coordinates": [[3, 43, [1, 2]]]}',
    '{"type": "LineString", "coordinates": [[3, 43, 1' + "0" * 400 + "]]}",
    '{"type": "LineString", "coordinates": [[3, 43, 1, 1, 1]]}',
    '{"type": "LineString", "coordinates": [[300, 43]]}',
    '{"type": "Point", "coordinates": []}',
    '{"type": "MultiLineString", "coordinates": [[], [[3, 43]]]}',
], ids=lambda g: g[:60])
def test_malformed_geometry_is_a_400(client, auth_headers, geometry):
    assert _create(client, auth_headers, geometry_geojson=geometry).status_code == 400


def test_only_type_and_coordinates_are_stored(client, auth_headers):
    """Text the quota would count once but the public list would inflate."""
    junk = json.dumps({**json.loads(LINE), "x": "\x01" * 1000}, indent=4)
    route = _create(client, auth_headers, geometry_geojson=junk, waypoints_json="[[3.0,  43.0]]").json()
    assert route["geometry_geojson"] == LINE
    assert route["waypoints_json"] == "[[3.0,43.0]]"
    listed = next(r for r in client.get("/routes").json() if r["id"] == route["id"])
    assert listed["waypoints_json"] is None


@pytest.mark.parametrize("waypoints", [
    "\x01" * 10, "{}", "[1]", '[["a", "b"]]', json.dumps([[3, 43]] * (routes.MAX_WAYPOINTS + 1)),
], ids=["text", "object", "number", "strings", "too many"])
def test_malformed_waypoints_are_a_400(client, auth_headers, waypoints):
    route_id = _route_id(client, auth_headers)
    body = {"name": "R", "waypoints_json": waypoints}
    assert client.post("/routes", json=body, headers=auth_headers).status_code == 400
    assert client.put(f"/routes/{route_id}", json=body, headers=auth_headers).status_code == 400
    assert client.put(f"/me/drafts/{route_id}", json=body, headers=auth_headers).status_code == 400


def test_list_shows_the_version_geometry_of_a_route_without_one(client, auth_headers):
    route_id = _route_id(client, auth_headers)
    with db_session.SessionLocal() as db:  # rows older than the column
        db.get(Route, route_id).geometry_geojson = None
        db.commit()
    listed = next(r for r in client.get("/routes").json() if r["id"] == route_id)
    assert json.loads(listed["geometry_geojson"])["coordinates"][0] == [3.0, 43.0]


@pytest.mark.parametrize("geometry_type, coordinates, center, segments", [
    ("LineString", [[3, 43], [4, 44]], [4, 44], 1),
    ("LineString", [], None, 1),
    ("MultiLineString", [[[3, 43], [4, 44]], [[5, 45], [6, 46]]], [6, 46], 2),
    ("MultiLineString", [], None, 0),
    ("Point", [3, 43], [3, 43], 0),
])
def test_every_accepted_geometry_can_be_read_back(
    client, auth_headers, geometry_type, coordinates, center, segments,
):
    """One route of an unusual type must not break the list for everyone."""
    geometry = json.dumps({"type": geometry_type, "coordinates": coordinates})
    route_id = _route_id(client, auth_headers, geometry_geojson=geometry)
    listed = client.get("/routes")
    assert listed.status_code == 200
    assert next(r for r in listed.json() if r["id"] == route_id)["center"] == center
    assert client.get(f"/routes/{route_id}").status_code == 200
    assert client.get("/me/routes", headers=auth_headers).status_code == 200
    gpx = client.get(f"/routes/{route_id}/gpx")
    assert gpx.status_code == 200
    assert gpx.text.count("<trkseg>") == segments
    assert client.get(f"/share/{route_id}").status_code == 200


def test_malformed_stored_geometry_does_not_break_the_list(client, auth_headers):
    route_id = _route_id(client, auth_headers)
    with db_session.SessionLocal() as db:
        db.get(Route, route_id).geometry_geojson = '{"type": "LineString", "coordinates": [[[3, 43]]]}'
        db.commit()
    assert client.get("/routes").status_code == 200


def test_reading_a_list_holds_no_connection(client, auth_headers):
    db = db_session.SessionLocal()
    before = db_session.engine.pool.checkedout()
    routes._get_public_list(db)
    assert db_session.engine.pool.checkedout() == before
    db.close()


def test_deleted_route_cannot_be_rewritten_as_a_draft(client, auth_headers):
    route_id = _route_id(client, auth_headers)
    client.delete(f"/routes/{route_id}", headers=auth_headers)
    assert client.put(f"/me/drafts/{route_id}", json={"name": "D"}, headers=auth_headers).status_code == 404


class TestAccountQuota:
    def test_number_of_routes(self, client, auth_headers, other_headers, monkeypatch):
        monkeypatch.setattr(routes, "MAX_ROUTES_PER_USER", 2)
        first = _route_id(client, auth_headers)
        _route_id(client, auth_headers)
        assert _create(client, auth_headers).status_code == 409
        assert client.post(f"/routes/{first}/fork", json={}, headers=auth_headers).status_code == 409
        new_draft = f"/me/drafts/{uuid.uuid4()}"
        assert client.put(new_draft, json={"name": "D"}, headers=auth_headers).status_code == 409
        # Deleting frees nothing while the route can still be restored.
        client.delete(f"/routes/{first}", headers=auth_headers)
        assert _create(client, auth_headers).status_code == 409
        # Someone else is not concerned.
        assert _create(client, other_headers).status_code == 201

    def test_deleted_route_stops_counting_once_it_cannot_be_restored(self, client, auth_headers, monkeypatch):
        monkeypatch.setattr(routes, "MAX_ROUTES_PER_USER", 1)
        route_id = _route_id(client, auth_headers)
        with db_session.SessionLocal() as db:
            db.get(Route, route_id).deleted_at = datetime.now(UTC) - timedelta(days=routes.RESTORE_DAYS + 1)
            db.commit()
        assert _create(client, auth_headers).status_code == 201

    def test_volume_of_routes(self, client, auth_headers, monkeypatch):
        monkeypatch.setattr(routes, "MAX_ROUTE_BYTES_PER_USER", 2 * len(LINE))
        route_id = _route_id(client, auth_headers)
        _route_id(client, auth_headers)
        assert _create(client, auth_headers).status_code == 409
        longer = {"name": "R", "geometry_geojson": LONGER}
        assert client.put(f"/routes/{route_id}", json=longer, headers=auth_headers).status_code == 409
        waypoints = {"name": "R", "waypoints_json": "[[3, 43]]"}
        assert client.put(f"/routes/{route_id}", json=waypoints, headers=auth_headers).status_code == 409

    def test_account_over_the_limit_can_still_edit(self, client, auth_headers, monkeypatch):
        route_id = _route_id(client, auth_headers)
        monkeypatch.setattr(routes, "MAX_ROUTE_BYTES_PER_USER", 1)
        monkeypatch.setattr(routes, "MAX_ROUTES_PER_USER", 0)
        body = {"name": "Renamed", "geometry_geojson": LINE}
        assert client.put(f"/routes/{route_id}", json=body, headers=auth_headers).status_code == 200
        assert client.put(f"/me/drafts/{route_id}", json=body, headers=auth_headers).status_code == 200

    @pytest.mark.parametrize("limit, value", [
        ("MAX_HISTORY_PER_USER", 2), ("MAX_HISTORY_BYTES_PER_USER", 2 * len(LINE)),
    ])
    def test_history(self, client, auth_headers, monkeypatch, limit, value):
        monkeypatch.setattr(routes, limit, value)
        route_id = _route_id(client, auth_headers)  # stores its first version
        version = {"geometry_geojson": LINE}
        suggestion = {"title": "S", "geometry_geojson": LINE}
        assert client.post(f"/routes/{route_id}/suggestions", json=suggestion, headers=auth_headers).status_code == 201
        assert client.post(f"/routes/{route_id}/suggestions", json=suggestion, headers=auth_headers).status_code == 409
        assert client.post(f"/routes/{route_id}/versions", json=version, headers=auth_headers).status_code == 409
        assert client.post(f"/routes/{route_id}/fork", json={}, headers=auth_headers).status_code == 409


def test_too_long_name_is_a_422_and_a_fork_name_always_fits(client, auth_headers):
    assert _create(client, auth_headers, name="x" * 256).status_code == 422
    route_id = _route_id(client, auth_headers, name="x" * 255)
    assert client.post(f"/routes/{route_id}/fork", json={}, headers=auth_headers).status_code == 201


class TestPointsOnSomeoneElsesRoute:
    def _annotate(self, client, headers, route_id):
        collection = client.post("/me/collections", json={"name": "C"}, headers=headers).json()
        return client.post(
            f"/me/collections/{collection['id']}/annotations",
            json={"icon": "water", "text": "Intrus", "lat": 43.0, "lon": 3.0, "route_id": route_id},
            headers=headers,
        )

    def test_refused_through_a_collection(self, client, auth_headers, other_headers):
        public = _route_id(client, auth_headers)
        private = _route_id(client, auth_headers, visibility="private")
        assert self._annotate(client, other_headers, public).status_code == 403
        assert self._annotate(client, other_headers, private).status_code == 404
        assert self._annotate(client, other_headers, str(uuid.uuid4())).status_code == 404
        assert self._annotate(client, other_headers, "1").status_code == 422
        assert client.get(f"/routes/{public}/annotations").json() == []

    def test_owner_still_can(self, client, auth_headers):
        route_id = _route_id(client, auth_headers)
        resp = self._annotate(client, auth_headers, route_id)
        assert resp.status_code == 201
        assert resp.json()["route_id"] == route_id
        assert "Intrus" in client.get(f"/routes/{route_id}/gpx").text

    def test_number_of_points_per_route(self, client, auth_headers, monkeypatch):
        monkeypatch.setattr(routes, "MAX_ANNOTATIONS_PER_ROUTE", 1)
        route_id = _route_id(client, auth_headers)
        assert self._annotate(client, auth_headers, route_id).status_code == 201
        assert self._annotate(client, auth_headers, route_id).status_code == 409
        point = {"lon": 3.0, "lat": 43.0}
        assert client.post(f"/routes/{route_id}/annotations", json=point, headers=auth_headers).status_code == 409

    def test_points_already_stored_are_hidden(self, client, auth_headers):
        route_id = _route_id(client, auth_headers)
        with db_session.SessionLocal() as db:
            db.add(RouteAnnotation(route_id=route_id, author_id=str(uuid.uuid4()), lon=3.0, lat=43.0, text="Intrus"))
            db.commit()
        assert client.get(f"/routes/{route_id}/annotations").json() == []
        assert "Intrus" not in client.get(f"/routes/{route_id}/gpx").text
