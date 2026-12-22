"""What one account can store in trips, and what one trip can return, is bounded.

Drives the real /trips handlers. Bulk rows are inserted directly in the
database: a trip filled before the limits existed must stay readable too.
"""
from __future__ import annotations

import io
import json
import uuid
import zipfile

import pytest

from app.db.models import Route, RouteVersion, Trip, TripPOI, TripStage
from app.db.session import SessionLocal, get_db
from app.main import app

GEOMETRY_LIMIT = 5_000_000
MB = 1_000_000


def _line(size: int) -> str:
    """A valid LineString of about ``size`` bytes."""
    point = [3.123456, 43.123456, 100.5]
    return json.dumps({"type": "LineString", "coordinates": [point] * max(2, size // 27)}, separators=(",", ":"))


SMALL = _line(100)


def _trip(client, headers, **fields) -> dict:
    body = {"name": "T", "sport": "gravel", "visibility": "public", "status": "planned", **fields}
    resp = client.post("/trips", json=body, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _route(client, headers) -> str:
    resp = client.post(
        "/routes", json={"name": "R", "visibility": "public", "geometry_geojson": SMALL}, headers=headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _insert(*rows) -> None:
    with SessionLocal() as db:
        db.add_all(rows)
        db.commit()


def _set_geometry(route_id: str, geometry: str | None) -> None:
    with SessionLocal() as db:
        db.query(Route).filter(Route.id == route_id).update({"geometry_geojson": geometry})
        db.commit()


def _stages(trip_id: str, count: int, route_id: str | None = None) -> list[TripStage]:
    return [
        TripStage(id=str(uuid.uuid4()), trip_id=trip_id, route_id=route_id, day_index=i, title=f"S{i}")
        for i in range(count)
    ]


def _pois(trip_id: str, count: int) -> list[TripPOI]:
    return [TripPOI(id=str(uuid.uuid4()), trip_id=trip_id, lon=3.0, lat=43.0) for _ in range(count)]


def _geometry_bytes(stages: list[dict]) -> int:
    return sum(len(s["route_geometry_geojson"] or "") for s in stages)


class TestCounts:
    def test_stages_per_trip(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        _insert(*_stages(trip["id"], 99))
        url = f"/trips/{trip['id']}/stages"
        assert client.post(url, json={}, headers=auth_headers).status_code == 201
        assert client.post(url, json={}, headers=auth_headers).status_code == 409

    def test_pois_per_trip(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        _insert(*_pois(trip["id"], 199))
        url = f"/trips/{trip['id']}/pois"
        poi = {"lon": 3.0, "lat": 43.0}
        assert client.post(url, json=poi, headers=auth_headers).status_code == 201
        assert client.post(url, json=poi, headers=auth_headers).status_code == 409

    def test_trips_per_user_also_through_fork(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        _insert(*[Trip(id=str(uuid.uuid4()), owner_id=trip["owner_id"], name="T") for _ in range(98)])
        assert client.post(f"/trips/{trip['id']}/fork", headers=auth_headers).status_code == 201
        assert client.post(f"/trips/{trip['id']}/fork", headers=auth_headers).status_code == 409
        assert client.post("/trips", json={"name": "T"}, headers=auth_headers).status_code == 409

    @pytest.mark.parametrize("rows", [lambda t: _stages(t, 101), lambda t: _pois(t, 201)])
    def test_fork_of_an_oversized_trip(self, client, auth_headers, rows):
        trip = _trip(client, auth_headers)
        _insert(*rows(trip["id"]))
        assert client.post(f"/trips/{trip['id']}/fork", headers=auth_headers).status_code == 409


class TestTextLengths:
    @pytest.mark.parametrize(("field", "limit"), [
        ("name", 255), ("description", 2000), ("region", 255), ("tags_json", 1000), ("cover_image_url", 1024),
    ])
    def test_trip(self, client, auth_headers, field, limit):
        trip = _trip(client, auth_headers, **{field: "x" * limit})
        assert trip[field] == "x" * limit
        too_long = {"name": "T", field: "x" * (limit + 1)}
        assert client.post("/trips", json=too_long, headers=auth_headers).status_code == 422
        assert client.put(f"/trips/{trip['id']}", json=too_long, headers=auth_headers).status_code == 422

    @pytest.mark.parametrize(("kind", "field", "limit"), [
        ("stages", "title", 255), ("stages", "description", 2000),
        ("pois", "name", 255), ("pois", "notes", 1000), ("pois", "source", 50),
    ])
    def test_stage_and_poi(self, client, auth_headers, kind, field, limit):
        url = f"/trips/{_trip(client, auth_headers)['id']}/{kind}"
        base = {"lon": 3.0, "lat": 43.0} if kind == "pois" else {}
        created = client.post(url, json={**base, field: "x" * limit}, headers=auth_headers)
        assert created.status_code == 201, created.text
        too_long = {**base, field: "x" * (limit + 1)}
        assert client.post(url, json=too_long, headers=auth_headers).status_code == 422
        if field != "source":  # not editable
            item = f"{url}/{created.json()['id']}"
            assert client.put(item, json=too_long, headers=auth_headers).status_code == 422


class TestGeometry:
    def test_attaching_beyond_the_limit_is_409(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        url = f"/trips/{trip['id']}/stages"
        big, small = _route(client, auth_headers), _route(client, auth_headers)
        _set_geometry(big, _line(2 * MB))
        for _ in range(2):
            assert client.post(url, json={"route_id": big}, headers=auth_headers).status_code == 201
        assert client.post(url, json={"route_id": big}, headers=auth_headers).status_code == 409
        # Another spelling of the same id does not get around it.
        assert client.post(url, json={"route_id": big.upper()}, headers=auth_headers).status_code == 409
        stage = client.post(url, json={"route_id": small}, headers=auth_headers).json()
        swap = client.put(f"{url}/{stage['id']}", json={"route_id": big}, headers=auth_headers)
        assert swap.status_code == 409
        # Unrelated edits still work.
        assert client.put(f"{url}/{stage['id']}", json={"title": "x"}, headers=auth_headers).status_code == 200

    def test_a_trip_over_the_limit_can_be_lightened(self, client, auth_headers, grown):
        url = f"/trips/{grown['id']}"
        stage = client.get(url).json()["stages"][0]
        small = _route(client, auth_headers)
        swap = client.put(f"{url}/stages/{stage['id']}", json={"route_id": small}, headers=auth_headers)
        assert swap.status_code == 200, swap.text
        back = client.put(f"{url}/stages/{stage['id']}", json={"route_id": stage["route_id"]}, headers=auth_headers)
        assert back.status_code == 409

    def test_one_route_over_the_limit(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        route_id = _route(client, auth_headers)
        stage = _stages(trip["id"], 1, route_id)[0]
        stage_id = stage.id
        _insert(stage)
        _set_geometry(route_id, _line(6 * MB))
        assert client.get(f"/trips/{trip['id']}").json()["stages"][0]["route_geometry_geojson"] is None
        assert client.get(f"/trips/{trip['id']}/stages/{stage_id}/gpx").status_code == 409

    @pytest.fixture
    def grown(self, client, auth_headers) -> dict:
        """40 stages on one route that became big after being attached."""
        trip = _trip(client, auth_headers)
        route_id = _route(client, auth_headers)
        _insert(*_stages(trip["id"], 40, route_id))
        _set_geometry(route_id, _line(MB))
        return trip

    def test_detail_reorder_and_update_stay_under_the_limit(self, client, auth_headers, grown):
        url = f"/trips/{grown['id']}"
        detail = client.get(url)
        assert detail.status_code == 200
        stages = detail.json()["stages"]
        assert len(stages) == 40
        assert all(s["route_name"] == "R" for s in stages)
        # The first stages keep their line, the others come without.
        assert 3 * MB < _geometry_bytes(stages) <= GEOMETRY_LIMIT
        assert stages[0]["route_geometry_geojson"]
        assert stages[-1]["route_geometry_geojson"] is None

        ids = [s["id"] for s in stages]
        reordered = client.put(f"{url}/stages/reorder", json={"stage_ids": ids[::-1]}, headers=auth_headers)
        assert [s["id"] for s in reordered.json()] == ids[::-1]
        assert _geometry_bytes(reordered.json()) <= GEOMETRY_LIMIT
        updated = client.put(url, json={"name": "T2"}, headers=auth_headers)
        assert _geometry_bytes(updated.json()["stages"]) <= GEOMETRY_LIMIT

    def test_exports_refuse_rather_than_truncate(self, client, grown):
        url = f"/trips/{grown['id']}"
        assert client.get(f"{url}/gpx").status_code == 409
        assert client.get(f"{url}/gpx/zip").status_code == 409
        stage_id = client.get(url).json()["stages"][-1]["id"]
        assert client.get(f"{url}/stages/{stage_id}/gpx").status_code == 200

    def test_geometry_kept_only_in_the_version_counts_too(self, client, auth_headers, grown):
        route_id = client.get(f"/trips/{grown['id']}").json()["stages"][0]["route_id"]
        with SessionLocal() as db:
            route = db.query(Route).filter(Route.id == route_id).one()
            db.query(RouteVersion).filter(RouteVersion.id == route.current_version_id).update(
                {"geometry_geojson": _line(MB)})
            db.commit()
        for empty in (None, ""):
            _set_geometry(route_id, empty)
            stages = client.get(f"/trips/{grown['id']}").json()["stages"]
            assert 3 * MB < _geometry_bytes(stages) <= GEOMETRY_LIMIT


class TestExistingTripsUnchanged:
    def test_64_stages_and_3_4_mb_are_served_whole(self, client, auth_headers):
        """The size of the largest public trips."""
        trip = _trip(client, auth_headers)
        geometry = _line(3_400_000 // 64)
        route_id = _route(client, auth_headers)
        _set_geometry(route_id, geometry)
        _insert(*_stages(trip["id"], 64, route_id))
        url = f"/trips/{trip['id']}"
        data = client.get(url).json()
        assert (data["stages_count"], data["days_count"]) == (64, 64)
        assert [s["route_geometry_geojson"] for s in data["stages"]] == [geometry] * 64
        listed = next(t for t in client.get("/trips").json() if t["id"] == trip["id"])
        assert (listed["stages_count"], listed["days_count"]) == (64, 64)
        assert client.get(f"{url}/gpx").text.count("<trk>") == 64
        with zipfile.ZipFile(io.BytesIO(client.get(f"{url}/gpx/zip").content)) as zf:
            assert len(zf.namelist()) == 64

    def test_merged_gpx_text(self, client, auth_headers):
        """Streamed, but byte for byte the same file; unusable lines are skipped."""
        trip = _trip(client, auth_headers)
        good, broken = _route(client, auth_headers), _route(client, auth_headers)
        _set_geometry(good, '{"type":"LineString","coordinates":[[3.1,43.1,10],[3.2,43.2]]}')
        _set_geometry(broken, '{"type":"Point","coordinates":[3.1,43.1]}')
        first, second, third = _stages(trip["id"], 3, good)
        first.title, second.route_id, third.title = "A & B", broken, None
        _insert(first, second, third)
        points = '      <trkpt lat="43.1" lon="3.1"><ele>10</ele></trkpt>\n      <trkpt lat="43.2" lon="3.2"></trkpt>'
        track = "  <trk>\n    <name>{}</name>\n    <trkseg>\n" + points + "\n    </trkseg>\n  </trk>"
        assert client.get(f"/trips/{trip['id']}/gpx").text == (
            '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="CHEMINS COMMUNS">\n'
            + track.format("A &amp; B") + "\n" + track.format("Jour 3") + "\n</gpx>"
        )

    def test_upper_case_stage_ids(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        first, second = _stages(trip["id"], 2, _route(client, auth_headers))
        ids = [second.id, first.id]
        _insert(first, second)
        url = f"/trips/{trip['id']}/stages"
        assert client.get(f"{url}/{ids[0].upper()}/gpx").status_code == 200
        resp = client.put(f"{url}/reorder", json={"stage_ids": [i.upper() for i in ids]}, headers=auth_headers)
        assert [s["id"] for s in resp.json()] == ids
        resp = client.put(f"{url}/reorder", json={"stage_ids": ["nope"]}, headers=auth_headers)
        assert resp.status_code == 404

    def test_empty_gpx(self, client, auth_headers):
        trip = _trip(client, auth_headers)
        assert client.get(f"/trips/{trip['id']}/gpx").text == (
            '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="CHEMINS COMMUNS">\n\n</gpx>'
        )


class TestConnectionReleased:
    """A response carrying geometry gives its connection back before leaving:
    slow readers must not hold the small pool (which froze the server)."""

    @pytest.mark.parametrize(("method", "path", "body"), [
        ("GET", "/trips", None),
        ("GET", "/trips/{trip}", None),
        ("GET", "/trips/{trip}/gpx", None),
        ("GET", "/trips/{trip}/gpx/zip", None),
        ("GET", "/trips/{trip}/stages/{stage}/gpx", None),
        ("PUT", "/trips/{trip}", {"name": "T2"}),
        ("POST", "/trips/{trip}/fork", None),
        ("POST", "/trips/{trip}/stages", {}),
        ("PUT", "/trips/{trip}/stages/{stage}", {"title": "x"}),
        ("PUT", "/trips/{trip}/stages/reorder", {"stage_ids": []}),
    ])
    def test_nothing_checked_out_when_the_handler_returns(self, client, auth_headers, method, path, body):
        trip = _trip(client, auth_headers)
        stage = _stages(trip["id"], 1, _route(client, auth_headers))[0]
        url = path.format(trip=trip["id"], stage=stage.id)
        _insert(stage)
        sessions = []

        def tracked_db():
            with SessionLocal() as db:
                yield db
                # After the handler, before the session is closed for us.
                sessions.append(db.in_transaction())

        app.dependency_overrides[get_db] = tracked_db
        try:
            resp = client.request(method, url, json=body, headers=auth_headers)
            assert resp.status_code in (200, 201), resp.text
        finally:
            app.dependency_overrides.pop(get_db)
        assert sessions
        assert not any(sessions)
