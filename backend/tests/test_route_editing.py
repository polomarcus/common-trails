"""Editing a route after its creation: everyone gets the new trace, only its owner
can read what it was before, and a bad value is a 422 that says so."""
import asyncio
import json
import uuid

import httpx
import pytest

from app.api import routes
from app.db import session as db_session
from app.db.models import Route, RouteVersion, Suggestion

START = [3.5, 43.5]  # the part its owner cuts off
OLD = json.dumps({"type": "LineString", "coordinates": [START, [3.6, 43.6], [3.7, 43.7]]}, separators=(",", ":"))
NEW = json.dumps({"type": "LineString", "coordinates": [[3.6, 43.6], [3.7, 43.7]]}, separators=(",", ":"))


@pytest.fixture
def other_headers(client) -> dict[str, str]:
    name = f"other_{uuid.uuid4().hex[:8]}"
    resp = client.post("/auth/register", json={
        "email": f"{name}@example.com", "password": "testpass123", "username": name,
    })
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _create(client, headers, **over) -> dict:
    body = {"name": "Boucle", "sport": "gravel", "visibility": "unlisted", "geometry_geojson": OLD, **over}
    resp = client.post("/routes", json=body, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _put(client, headers, route_id, **over):
    body = {"name": "Boucle", "sport": "gravel", "visibility": "unlisted", "geometry_geojson": NEW, **over}
    return client.put(f"/routes/{route_id}", json=body, headers=headers)


def _versions(route_id) -> int:
    with db_session.SessionLocal() as db:
        return db.query(RouteVersion).filter(RouteVersion.route_id == route_id).count()


def _edit_with_put(client, headers, route_id):
    visibility = client.get(f"/routes/{route_id}", headers=headers).json()["visibility"]
    assert _put(client, headers, route_id, visibility=visibility).status_code == 200


def _edit_with_version(client, headers, route_id):
    resp = client.post(f"/routes/{route_id}/versions", json={"geometry_geojson": NEW}, headers=headers)
    assert resp.status_code == 201


@pytest.mark.parametrize("edit", [_edit_with_put, _edit_with_version])
class TestTheNewTraceReplacesTheOldOne:
    def test_everywhere_the_route_is_read(self, client, auth_headers, edit):
        route_id = _create(client, auth_headers, visibility="public")["id"]
        edit(client, auth_headers, route_id)

        assert client.get(f"/routes/{route_id}").json()["geometry_geojson"] == NEW
        assert client.get(f"/routes/batch?ids={route_id}").json()[0]["geometry_geojson"] == NEW
        listed = next(r for r in client.get("/routes").json() if r["id"] == route_id)
        assert START not in json.loads(listed["geometry_geojson"])["coordinates"]
        for address in (f"/routes/{route_id}/gpx", f"/share/{route_id}/route.gpx"):
            gpx = client.get(address)
            assert gpx.text.count("<trkpt") == 2, address
            assert f'lon="{START[0]}"' not in gpx.text, address

    def test_a_copy_never_carries_the_old_one(self, client, auth_headers, other_headers, edit):
        route_id = _create(client, auth_headers)["id"]
        edit(client, auth_headers, route_id)
        copy = client.post(f"/routes/{route_id}/fork", headers=other_headers).json()
        assert client.get(f"/routes/{copy['id']}", headers=other_headers).json()["geometry_geojson"] == NEW
        versions = client.get(f"/routes/{copy['id']}/versions", headers=other_headers).json()
        assert [v["geometry_geojson"] for v in versions] == [NEW]

    def test_what_described_the_old_trace_goes_with_it(self, client, auth_headers, edit):
        """Kept, the editor would rebuild the old trace from its points, and the
        page would show the distance of another ride."""
        route_id = _create(
            client, auth_headers, waypoints_json=json.dumps([START, [3.7, 43.7]]), distance_m=9000.0,
            elevation_gain_m=120.0, surface_pct='{"gravel": 100}',
        )["id"]
        edit(client, auth_headers, route_id)
        route = client.get(f"/routes/{route_id}").json()
        stale = ("waypoints_json", "distance_m", "elevation_gain_m", "surface_pct")
        assert {key: route[key] for key in stale} == dict.fromkeys(stale)


class TestSavingFromTheEditor:
    def test_the_new_points_and_figures_are_kept(self, client, auth_headers):
        route_id = _create(client, auth_headers, distance_m=9000.0)["id"]
        sent = {"waypoints_json": "[[3.6,43.6],[3.7,43.7]]", "distance_m": 4000.0,
                "elevation_gain_m": 60.0, "surface_pct": '{"dirt": 100}'}
        assert _put(client, auth_headers, route_id, **sent).status_code == 200
        route = client.get(f"/routes/{route_id}").json()
        assert {key: route[key] for key in sent} == sent

    FIGURES = {"distance_m": 9000.0, "elevation_gain_m": 120.0, "surface_pct": '{"paved":62,"unpaved":38}'}

    @pytest.mark.parametrize("sent", [{}, {"surface_pct": None, "elevation_gain_m": None}], ids=["absent", "null"])
    def test_another_trace_without_figures_has_none(self, client, auth_headers, sent):
        """The altitude or the ground could not be read: unknown, not the old ones."""
        route_id = _create(client, auth_headers, **self.FIGURES)["id"]
        assert _put(client, auth_headers, route_id, distance_m=4000.0, **sent).status_code == 200
        route = client.get(f"/routes/{route_id}").json()
        assert (route["distance_m"], route["elevation_gain_m"], route["surface_pct"]) == (4000.0, None, None)

    @pytest.mark.parametrize("trace", [{}, {"geometry_geojson": OLD}], ids=["trace not sent", "same trace"])
    def test_the_same_trace_keeps_its_figures(self, client, auth_headers, trace):
        points = "[[3.5,43.5],[3.7,43.7]]"
        route_id = _create(client, auth_headers, waypoints_json=points, **self.FIGURES)["id"]
        body = {"name": "Renommée", **trace}
        assert client.put(f"/routes/{route_id}", json=body, headers=auth_headers).status_code == 200
        route = client.get(f"/routes/{route_id}").json()
        assert route["name"] == "Renommée"
        kept = {**self.FIGURES, "waypoints_json": points, "geometry_geojson": OLD}
        assert {key: route[key] for key in kept} == kept

    def test_the_current_version_follows_without_piling_up(self, client, auth_headers):
        route = _create(client, auth_headers)
        for _ in range(3):
            _put(client, auth_headers, route["id"], geometry_geojson=OLD, distance_m=1.0)
            _put(client, auth_headers, route["id"], distance_m=4000.0, elevation_gain_m=60.0)
        [version] = client.get(f"/routes/{route['id']}/versions", headers=auth_headers).json()
        assert version["id"] == client.get(f"/routes/{route['id']}").json()["current_version_id"]
        assert (version["geometry_geojson"], version["distance_m"], version["elevation_gain_m"]) == (NEW, 4000.0, 60.0)

    @pytest.mark.parametrize("limit", ["MAX_HISTORY_PER_USER", "MAX_HISTORY_BYTES_PER_USER"])
    def test_an_account_at_the_history_limit_can_still_correct_its_trace(
        self, client, auth_headers, monkeypatch, limit,
    ):
        route_id = _create(client, auth_headers)["id"]
        monkeypatch.setattr(routes, limit, 0)
        assert _put(client, auth_headers, route_id).status_code == 200
        assert client.get(f"/routes/{route_id}").json()["geometry_geojson"] == NEW
        assert _versions(route_id) == 1

    def test_a_tagged_version_keeps_its_file(self, client, auth_headers):
        route = _create(client, auth_headers)
        tag = {"tag": "v1", "version_id": route["current_version_id"]}
        assert client.post(f"/routes/{route['id']}/tags", json=tag, headers=auth_headers).status_code == 201
        _edit_with_put(client, auth_headers, route["id"])
        assert client.get(f"/routes/{route['id']}").json()["geometry_geojson"] == NEW
        assert client.get(f"/routes/{route['id']}/tags/v1/gpx", headers=auth_headers).text.count("<trkpt") == 3

    def test_what_is_not_sent_is_left_alone(self, client, auth_headers):
        """The schema's defaults are those of a creation: applied here, a save
        without ``visibility`` published a private route."""
        route_id = _create(client, auth_headers, visibility="private", description="Départ du lac")["id"]
        body = {"name": "Boucle courte", "geometry_geojson": NEW}
        assert client.put(f"/routes/{route_id}", json=body, headers=auth_headers).status_code == 200
        route = client.get(f"/routes/{route_id}", headers=auth_headers).json()
        assert (route["name"], route["sport"], route["visibility"], route["description"]) == (
            "Boucle courte", "gravel", "private", "Départ du lac",
        )

    def test_a_draft_stays_a_draft(self, client, auth_headers):
        route_id = _create(client, auth_headers, status="draft", visibility="public")["id"]
        body = {"name": "Boucle courte", "geometry_geojson": NEW}
        assert client.put(f"/routes/{route_id}", json=body, headers=auth_headers).json()["status"] == "draft"
        assert route_id not in [r["id"] for r in client.get("/routes").json()]

    def test_a_draft_has_no_older_trace_underneath(self, client, auth_headers):
        route_id = _create(client, auth_headers)["id"]
        assert client.put(f"/me/drafts/{route_id}", json={"name": "D"}, headers=auth_headers).status_code == 200
        assert not client.get(f"/routes/{route_id}", headers=auth_headers).json()["geometry_geojson"]


class TestThePastBelongsToTheOwner:
    @pytest.fixture
    def edited(self, client, auth_headers) -> dict:
        """A shared route, tagged, then cut: its older versions hold the start."""
        route = _create(client, auth_headers)
        tag = {"tag": "v1", "version_id": route["current_version_id"]}
        assert client.post(f"/routes/{route['id']}/tags", json=tag, headers=auth_headers).status_code == 201
        _edit_with_version(client, auth_headers, route["id"])
        return route

    def test_versions(self, client, auth_headers, other_headers, edited):
        url = f"/routes/{edited['id']}/versions"
        assert client.get(url).status_code == 404
        assert client.get(url, headers=other_headers).status_code == 404
        assert len(client.get(url, headers=auth_headers).json()) == 2

    def test_file_of_a_tag(self, client, auth_headers, other_headers, edited):
        url = f"/routes/{edited['id']}/tags/v1/gpx"
        assert client.get(url).status_code == 404
        assert client.get(url, headers=other_headers).status_code == 404
        assert client.get(url, headers=auth_headers).status_code == 200

    def test_file_of_a_tag_on_a_deleted_route(self, client, auth_headers):
        route = _create(client, auth_headers)
        tag = {"tag": "v1", "version_id": route["current_version_id"]}
        client.post(f"/routes/{route['id']}/tags", json=tag, headers=auth_headers)
        assert client.get(f"/routes/{route['id']}/tags/v1/gpx").status_code == 200
        client.delete(f"/routes/{route['id']}", headers=auth_headers)
        assert client.get(f"/routes/{route['id']}/tags/v1/gpx").status_code == 404

    def test_a_tag_only_takes_a_version_of_its_own_route(self, client, auth_headers, other_headers):
        theirs = _create(client, auth_headers)
        mine = _create(client, other_headers, geometry_geojson=NEW)
        tag = {"tag": "x", "version_id": theirs["current_version_id"]}
        assert client.post(f"/routes/{mine['id']}/tags", json=tag, headers=other_headers).status_code == 404

    def test_suggestions(self, client, auth_headers, other_headers):
        """They are drawn from the trace of the day."""
        route_id = _create(client, auth_headers)["id"]
        url = f"/routes/{route_id}/suggestions"
        body = {"title": "Par le haut", "geometry_geojson": OLD}
        assert client.post(url, json=body, headers=other_headers).status_code == 201
        assert client.get(url).json() == []
        assert len(client.get(url, headers=other_headers).json()) == 1  # its author
        assert len(client.get(url, headers=auth_headers).json()) == 1
        with db_session.SessionLocal() as db:  # and nobody else's for its author
            db.add(Suggestion(route_id=route_id, author_id=str(uuid.uuid4()), title="Autre"))
            db.commit()
        assert len(client.get(url, headers=other_headers).json()) == 1
        assert len(client.get(url, headers=auth_headers).json()) == 2


class TestOriginOfACopy:
    def test_is_not_shown_to_those_who_open_the_copy(self, client, auth_headers, other_headers):
        """The id of a route shared by link IS the link."""
        source = _create(client, auth_headers)
        copy = _create(client, other_headers, forked_from_id=source["id"], visibility="public")
        assert copy["forked_from_id"] == source["id"]
        assert client.get(f"/routes/{copy['id']}", headers=other_headers).json()["forked_from_id"] == source["id"]
        assert client.get(f"/routes/{copy['id']}").json()["forked_from_id"] is None
        assert client.get(f"/routes/batch?ids={copy['id']}").json()[0]["forked_from_id"] is None
        listed = next(r for r in client.get("/routes").json() if r["id"] == copy["id"])
        assert listed["forked_from_id"] is None

    @pytest.mark.parametrize("origin", ["unknown", "not an id", "private", "deleted"])
    def test_a_lost_original_does_not_cost_the_trace(self, client, auth_headers, other_headers, origin):
        source = {"unknown": str(uuid.uuid4()), "not an id": "42"}.get(origin)
        if source is None:
            source = _create(client, auth_headers, visibility="private" if origin == "private" else "unlisted")["id"]
        if origin == "deleted":
            client.delete(f"/routes/{source}", headers=auth_headers)
        copy = _create(client, other_headers, forked_from_id=source)
        assert copy["forked_from_id"] is None
        assert copy["geometry_geojson"] == OLD
        draft = client.put(f"/me/drafts/{uuid.uuid4()}", json={"forked_from_id": source}, headers=other_headers)
        assert (draft.status_code, draft.json()["forked_from_id"]) == (200, None)

    def test_a_duplicate_can_be_edited_like_the_original(self, client, auth_headers):
        points = "[[3.5,43.5],[3.7,43.7]]"
        source = _create(client, auth_headers, waypoints_json=points, surface_pct='{"dirt": 100}', distance_m=9.0)
        copy = client.post(f"/routes/{source['id']}/fork", json={"name": "Copie"}, headers=auth_headers).json()
        assert (copy["name"], copy["visibility"]) == ("Copie", "private")
        for key in ("waypoints_json", "surface_pct", "distance_m", "geometry_geojson"):
            assert copy[key] == source[key], key

    def test_a_private_route_cannot_be_told_from_a_missing_one(self, client, auth_headers, other_headers):
        private = _create(client, auth_headers, visibility="private")["id"]
        answers = [client.post(f"/routes/{i}/fork", headers=other_headers) for i in (private, uuid.uuid4())]
        assert [a.status_code for a in answers] == [404, 404]
        assert answers[0].text == answers[1].text
        answers = [client.get(f"/routes/{i}/forks", headers=other_headers) for i in (private, uuid.uuid4())]
        assert [a.status_code for a in answers] == [404, 404]
        assert answers[0].text == answers[1].text
        assert client.get(f"/routes/{private}/forks", headers=auth_headers).json() == []


class TestUnknownValueIsA422:
    @pytest.mark.parametrize("method, path, fields", [
        ("POST", "/routes", ("sport", "visibility")),
        ("PUT", "/routes/{id}", ("sport", "visibility")),
        ("PATCH", "/routes/{id}", ("sport", "visibility")),
        ("PUT", "/me/drafts/{id}", ("sport",)),  # a draft is always private
    ])
    def test_on_every_write(self, client, auth_headers, method, path, fields):
        path = path.replace("{id}", _create(client, auth_headers)["id"])
        for field in fields:
            resp = client.request(method, path, json={"name": "R", field: "trottinette"}, headers=auth_headers)
            assert resp.status_code == 422, field
            [error] = resp.json()["detail"]
            assert error["loc"] == ["body", field]
            assert ("'gravel'" if field == "sport" else "'unlisted'") in error["msg"]  # says what is accepted

    @pytest.mark.parametrize("path", [
        "/routes?sport=trottinette", "/routes?visibility=trottinette",
        "/routes?visibility=private&sport=trottinette", "/me/routes?sport=trottinette",
    ])
    def test_on_the_lists(self, client, auth_headers, path):
        assert client.get(path, headers=auth_headers).status_code == 422


def test_every_value_the_database_knows_is_accepted(client, auth_headers):
    for sport in Route.sport.type.enums:
        assert _create(client, auth_headers, sport=sport)["sport"] == sport
        assert client.get(f"/me/routes?sport={sport}", headers=auth_headers).status_code == 200
    for visibility in Route.visibility.type.enums:
        assert _create(client, auth_headers, visibility=visibility)["visibility"] == visibility


def test_my_list_is_light_and_the_route_itself_complete(client, auth_headers):
    """The page of a rider's routes shows no trace: it was sent every point of all."""
    line = {"type": "LineString", "coordinates": [[3 + i / 10_000, 43, 100 + i] for i in range(500)]}
    route = _create(client, auth_headers, geometry_geojson=json.dumps(line), waypoints_json="[[3,43]]")
    [listed] = client.get("/me/routes", headers=auth_headers).json()
    assert json.loads(listed["geometry_geojson"])["coordinates"] == [[3.0, 43.0], [3.0499, 43.0]]
    assert listed["waypoints_json"] is None
    assert listed["center"] == route["center"]
    full = client.get(f"/routes/{route['id']}", headers=auth_headers).json()
    assert len(json.loads(full["geometry_geojson"])["coordinates"]) == 500
    assert full["waypoints_json"] == "[[3,43]]"


class TestTwoEditorsOnOneRoute:
    """A route open in two tabs, or on a phone and a computer: the second save must
    not silently replace the first one (there is no older version to go back to)."""

    def test_the_second_save_is_refused_and_the_first_one_stays(self, client, auth_headers):
        opened = _create(client, auth_headers, waypoints_json="[[3.5,43.5],[3.7,43.7]]")
        route_id, seen = opened["id"], opened["revision"]
        assert client.get(f"/routes/{route_id}", headers=auth_headers).json()["revision"] == seen
        first = _put(client, auth_headers, route_id, based_on=seen)
        assert first.status_code == 200
        assert first.json()["revision"] != seen
        other = json.dumps({"type": "LineString", "coordinates": [START, [3.9, 43.9]]})
        assert _put(client, auth_headers, route_id, based_on=seen, geometry_geojson=other).status_code == 412
        assert client.get(f"/routes/{route_id}", headers=auth_headers).json()["geometry_geojson"] == NEW
        # From what is there now, it goes on.
        assert _put(client, auth_headers, route_id, based_on=first.json()["revision"],
                    geometry_geojson=other).status_code == 200

    def test_refused_at_the_same_time_they_do_not_wait_for_each_other(self, client, auth_headers):
        """The first one must let go of the row before its session closes: that takes the
        event loop, which the second one blocks while it waits (the whole API then froze)."""
        opened = _create(client, auth_headers)

        async def save_all() -> list[int]:
            transport = httpx.ASGITransport(app=client.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test", headers=auth_headers) as browser:
                body = {"name": "Boucle", "geometry_geojson": NEW, "based_on": "stale"}
                answers = await asyncio.gather(*(browser.put(f"/routes/{opened['id']}", json=body) for _ in range(8)))
                return [answer.status_code for answer in answers]

        assert asyncio.run(save_all()) == [412] * 8

    def test_a_save_sent_again_after_its_answer_got_lost(self, client, auth_headers):
        opened = _create(client, auth_headers)
        for _ in range(2):
            assert _put(client, auth_headers, opened["id"], based_on=opened["revision"]).status_code == 200

    def test_reading_renaming_and_sharing_are_not_a_new_trace(self, client, auth_headers):
        opened = _create(client, auth_headers, visibility="private")
        url = f"/routes/{opened['id']}"
        client.get(url, headers=auth_headers)
        client.patch(url, json={"name": "Autre nom", "visibility": "unlisted"}, headers=auth_headers)
        assert client.get(url, headers=auth_headers).json()["revision"] == opened["revision"]
        assert _put(client, auth_headers, opened["id"], based_on=opened["revision"]).status_code == 200


def test_the_owner_is_an_internal_id_that_only_they_receive(client, auth_headers, other_headers):
    source = _create(client, auth_headers, visibility="public")
    route = _create(client, auth_headers, visibility="public", forked_from_id=source["id"])
    url = f"/routes/{route['id']}"
    assert client.get(url, headers=auth_headers).json()["owner_id"] == route["owner_id"] is not None
    for headers in ({}, other_headers):
        answers = [
            client.get(url, headers=headers), client.get(f"/routes/batch?ids={route['id']}", headers=headers),
            client.get("/routes", headers=headers), client.get(f"/routes/{source['id']}/forks", headers=headers),
        ]
        for answer in answers:
            assert answer.status_code == 200
            assert route["id"] in answer.text
            assert route["owner_id"] not in answer.text
