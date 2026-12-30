"""GPX of a route: the download button (``/routes/{id}/gpx``) and the address
gpx.studio fetches from its own page (``/share/{id}/route.gpx``)."""
import json
from urllib.parse import unquote

import gpxpy
import pytest

from app.services.route_gpx import RouteWaypoint, build_route_gpx, gpx_content_disposition

LINE_3D = json.dumps({
    "type": "LineString",
    "coordinates": [[4.83, 45.75, 180.0], [4.84, 45.76, 195.5], [4.85, 45.77, 210.0]],
})
STUDIO = {"Origin": "https://gpx.studio"}


def _create(client, headers, visibility="public", name="Boucle", geometry=LINE_3D) -> str:
    resp = client.post(
        "/routes",
        json={"name": name, "sport": "gravel", "visibility": visibility, "geometry_geojson": geometry},
        headers=headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


# ── The file ─────────────────────────────────────────────────────────────────


def test_gpx_is_valid_and_keeps_elevation():
    xml = build_route_gpx("Côte & <vignes>", LINE_3D, [RouteWaypoint(4.84, 45.76, "water", "Source \"froide\"")])
    assert 'xmlns="http://www.topografix.com/GPX/1/1"' in xml  # GPS units refuse a file without it
    gpx = gpxpy.parse(xml)
    assert gpx.name == gpx.tracks[0].name == "Côte & <vignes>"
    points = gpx.tracks[0].segments[0].points
    assert [(p.longitude, p.latitude, p.elevation) for p in points] == [
        (4.83, 45.75, 180.0), (4.84, 45.76, 195.5), (4.85, 45.77, 210.0),
    ]
    assert gpx.waypoints[0].name.endswith('Source "froide"')


@pytest.mark.parametrize("coords", [
    [[4.83, 45.75], [4.84, 45.76]],
    [[4.83, 45.75, 0], [4.84, 45.76, 0]],
])
def test_unknown_elevation_is_left_out(coords):
    xml = build_route_gpx("x", json.dumps({"type": "LineString", "coordinates": coords}))
    assert "<trkpt" in xml and "<ele>" not in xml


def test_multiline_keeps_its_gaps():
    geometry = json.dumps({"type": "MultiLineString", "coordinates": [[[1, 45], [2, 45]], [[3, 45], [4, 45]]]})
    gpx = gpxpy.parse(build_route_gpx("x", geometry))
    assert [len(s.points) for s in gpx.tracks[0].segments] == [2, 2]


@pytest.mark.parametrize("geometry", ["", "not json", "[]", '{"type":"Point","coordinates":[1,2]}',
                                      '{"type":"LineString","coordinates":[[[1,2]]]}'])
def test_a_geometry_without_a_line_is_still_a_readable_file(geometry):
    assert not any(s.points for s in gpxpy.parse(build_route_gpx("x", geometry)).tracks[0].segments)


def test_control_characters_do_not_break_the_file():
    xml = build_route_gpx("Bou\x0bcle\x00", LINE_3D, [RouteWaypoint(4.84, 45.76, "water", "Font\x1faine")])
    gpx = gpxpy.parse(xml)
    assert gpx.tracks[0].name == "Boucle"
    assert gpx.waypoints[0].name.endswith("Fontaine")
    assert gpxpy.parse(build_route_gpx("\x0b", LINE_3D)).tracks[0].name == "itineraire"


def test_download_name_is_a_valid_header_for_any_name():
    value = gpx_content_disposition('Tour 🚴 du "lac"\r\nX-Evil: 1')
    value.encode("latin-1")
    assert "\r" not in value and "\n" not in value
    assert value.count('"') == 2
    assert unquote(gpx_content_disposition("Forêt d'Écouves").split("''")[1]) == "Forêt_d_Écouves.gpx"
    assert unquote(gpx_content_disposition("🚴").split("''")[1]) == "itineraire.gpx"


# ── The two addresses ────────────────────────────────────────────────────────


def test_route_with_an_emoji_name_downloads(client, auth_headers):
    route_id = _create(client, auth_headers, name="Tour 🚴")
    resp = client.get(f"/routes/{route_id}/gpx")
    assert resp.status_code == 200
    assert gpxpy.parse(resp.text).tracks[0].name == "Tour 🚴"


@pytest.mark.parametrize("visibility", ["public", "unlisted"])
def test_gpx_studio_can_fetch_a_shared_route(client, auth_headers, visibility):
    route_id = _create(client, auth_headers, visibility)
    resp = client.get(f"/share/{route_id}/route.gpx", headers=STUDIO)
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "*"
    assert "access-control-allow-credentials" not in resp.headers
    assert resp.headers["content-type"].startswith("application/gpx+xml")
    assert len(gpxpy.parse(resp.text).tracks[0].segments[0].points) == 3


def test_a_private_route_never_leaves_through_the_open_address(client, auth_headers):
    route_id = _create(client, auth_headers, "private")
    # Even with its owner's session: a third-party page must not be able to use it.
    token = auth_headers["Authorization"].split(" ", 1)[1]
    for headers in ({}, auth_headers, {"Cookie": f"auth_token={token}"}):
        resp = client.get(f"/share/{route_id}/route.gpx", headers={**STUDIO, **headers})
        assert resp.status_code == 404
    # The owner keeps the first-party download, closed to other sites and people.
    own = client.get(f"/routes/{route_id}/gpx", headers={**auth_headers, **STUDIO})
    assert own.status_code == 200
    assert "access-control-allow-origin" not in own.headers
    client.cookies.clear()
    assert client.get(f"/routes/{route_id}/gpx").status_code == 404


def test_a_deleted_route_is_gone(client, auth_headers):
    route_id = _create(client, auth_headers)
    assert client.delete(f"/routes/{route_id}", headers=auth_headers).status_code == 204
    assert client.get(f"/share/{route_id}/route.gpx").status_code == 404


def test_the_rest_of_share_stays_closed_to_other_sites(client, auth_headers):
    route_id = _create(client, auth_headers)
    for path in (f"/share/{route_id}", f"/share/{route_id}/og-image", f"/routes/{route_id}"):
        assert "access-control-allow-origin" not in client.get(path, headers=STUDIO).headers
