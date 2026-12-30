"""TCX files: loose, gzipped, in a zip, through the real parsers and route.

Before, ``.tcx`` was neither imported nor counted: a rider whose history was
recorded on an older Garmin / Polar saw those rides vanish from the import
without a word.
"""
from __future__ import annotations

import gzip
import io
import json
import re
import time
import zipfile
from datetime import UTC, datetime, timedelta

import pytest

from app.services import gpx as gpx_service
from app.services import trace_files
from app.services.tcx_parser import SKIP_OUT_OF_SCOPE, SKIP_PLANNED, SKIP_SEVERAL, parse_tcx
from tests.synthetic_exports import make_fit, make_gpx, make_tcx

START = datetime(2024, 5, 4, 7, 30, tzinfo=UTC)


def _activity(tcx: bytes) -> str:
    return re.search(rb"<Activity .*</Activity>", tcx, re.S).group().decode()


def _wrap(body: str) -> bytes:
    return (
        '<?xml version="1.0"?><TrainingCenterDatabase '
        'xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" '
        f'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">{body}</TrainingCenterDatabase>'
    ).encode()


# ── The parser ──────────────────────────────────────────────────────────


def test_reads_the_same_ride_as_the_gpx_of_the_same_points():
    tcx = parse_tcx(make_tcx(1, start=START))
    gpx = gpx_service.parse_gpx(make_gpx("x", 1, start=START))
    assert json.loads(tcx["geometry_geojson"]) == json.loads(gpx["geometry_geojson"])
    assert tcx["distance_m"] == pytest.approx(gpx["distance_m"], rel=0.001)
    assert tcx["elevation_gain_m"] == gpx["elevation_gain_m"]
    assert tcx["activity_date"] == gpx["activity_date"] == START
    assert "skip_reason" not in tcx


def test_strava_leading_spaces_are_not_a_corrupted_file():
    assert parse_tcx(make_tcx(1, start=START, prefix=" " * 10))["coord_count"] == 30


@pytest.mark.parametrize(("attr", "sport"), [("Running", "running"), ("Biking", None), ("Other", None)])
def test_sport_is_never_guessed(attr, sport):
    """"Biking" is road, gravel or MTB: the CSV or the rider says which."""
    parsed = parse_tcx(make_tcx(1, start=START, sport=attr))
    assert parsed["sport"] == sport
    assert "skip_reason" not in parsed


def test_virtual_and_out_of_scope_rides_are_skipped():
    assert parse_tcx(make_tcx(1, start=START, creator="ROUVY App"))["skip_code"] == SKIP_OUT_OF_SCOPE
    assert parse_tcx(make_tcx(1, start=START, sport="Swimming"))["skip_code"] == SKIP_OUT_OF_SCOPE


def test_a_course_is_a_planned_route_not_a_ride():
    track = re.search(r"<Track>.*</Track>", make_tcx(1, start=START).decode(), re.S).group()
    parsed = parse_tcx(_wrap(f"<Courses><Course><Name>Plan</Name>{track}</Course></Courses>"))
    assert parsed["geometry_geojson"] is None
    assert parsed["skip_code"] == SKIP_PLANNED


def test_several_activities_are_not_merged_into_one_line():
    both = _activity(make_tcx(1, start=START)) + _activity(make_tcx(9, start=START + timedelta(days=1)))
    assert parse_tcx(_wrap(f"<Activities>{both}</Activities>"))["skip_code"] == SKIP_SEVERAL
    # An indoor session next to one ride does not hide the ride.
    one = _activity(make_tcx(1, start=START, positions=False)) + _activity(
        make_tcx(9, start=START + timedelta(days=1), sport="Running"),
    )
    parsed = parse_tcx(_wrap(f"<Activities>{one}</Activities>"))
    assert "skip_reason" not in parsed
    assert parsed["sport"] == "running"
    assert parsed["activity_date"] == START + timedelta(days=1)


def test_missing_fix_and_missing_altitude():
    tcx = make_tcx(1, start=START).decode()
    zeros = re.sub(r"(<LatitudeDegrees>)[^<]+(</LatitudeDegrees><LongitudeDegrees>)[^<]+", r"\g<1>0.0\g<2>0.0", tcx, count=1)
    parsed = parse_tcx(zeros.encode())
    assert (parsed["coord_count"], parsed["invalid_point_count"]) == (29, 1)
    flat = re.sub(r"<AltitudeMeters>[^<]+</AltitudeMeters>", "", tcx, count=1)
    assert {len(c) for c in json.loads(parse_tcx(flat.encode())["geometry_geojson"])["coordinates"]} == {2}


def test_bounds_and_entities(monkeypatch):
    bomb = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><TrainingCenterDatabase>&a;</TrainingCenterDatabase>'
    with pytest.raises(ValueError):
        parse_tcx(bomb)
    monkeypatch.setattr("app.services.tcx_parser.MAX_GPX_COORDS", 10)
    with pytest.raises(gpx_service.TraceTooDenseError):
        parse_tcx(make_tcx(1, start=START))
    assert parse_tcx(make_tcx(1, start=START), bounded=False)["coord_count"] == 30


def test_a_file_made_of_nested_tags_is_refused_at_once():
    """A 400 KB file of nested tags held the only parse slot for minutes."""
    depth = 60_000
    began = time.process_time()
    with pytest.raises(ValueError, match="nested"):
        parse_tcx(_wrap("<a>" * depth + "</a>" * depth))
    assert time.process_time() - began < 2


def test_start_time_is_when_the_rider_pressed_start():
    """The GPS fix may come minutes later; Garmin's summary has the start."""
    late = make_tcx(1, start=START + timedelta(seconds=90)).decode()
    late = re.sub(r"<Id>[^<]+</Id>", f"<Id>{START:%Y-%m-%dT%H:%M:%SZ}</Id>", late)
    parsed = parse_tcx(late.encode())
    assert (parsed["start_time"], parsed["activity_date"]) == (START, START + timedelta(seconds=90))


@pytest.mark.parametrize(("name", "ext"), [
    ("a.gpx", ".gpx"), ("A.FIT", ".fit"), ("activities/1.tcx.gz", ".tcx"), ("b.fit.GZ", ".fit"),
    ("a.gz", None), ("tcx", None), ("notes.txt", None), ("export.zip", None), ("", None), (None, None),
])
def test_trace_extension(name, ext):
    assert trace_files.trace_extension(name) == ext


# ── The import route ────────────────────────────────────────────────────


@pytest.fixture
def upload(client, auth_headers):
    def _upload(name: str, content: bytes, **data) -> dict:
        resp = client.post(
            "/imports/files", headers=auth_headers,
            files={"file": (name, content, "application/octet-stream")}, data=data,
        )
        assert resp.status_code == 202, resp.text
        return resp.json()
    return _upload


def _codes(answer: dict) -> list[str]:
    return [r["code"] for r in answer["reasons"]]


@pytest.mark.parametrize(("name", "zipped"), [("sortie.tcx", False), ("sortie.TCX.gz", True)])
def test_loose_tcx_is_imported(upload, name, zipped):
    raw = make_tcx(31 + zipped, start=START + timedelta(days=31 + zipped))
    answer = upload(name, gzip.compress(raw) if zipped else raw, sport="gravel")
    assert (answer["imported"], answer["errors"]) == (1, [])


def test_loose_tcx_without_any_sport_asks_for_one(upload):
    answer = upload("sortie.tcx", make_tcx(33, start=START + timedelta(days=33)))
    assert (answer["imported"], _codes(answer)) == (0, ["unknown_sport"])


def test_fit_that_knows_its_sport_needs_no_choice(upload):
    fit = make_fit(34, start=START + timedelta(days=34), sport="cycling", sub_sport="mountain")
    assert upload("sortie.fit", fit)["imported"] == 1
    assert upload("autre.fit.gz", gzip.compress(
        make_fit(35, start=START + timedelta(days=35), sport="running")))["imported"] == 1


def test_zip_with_tcx_members(upload):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("a.tcx", make_tcx(36, start=START + timedelta(days=36)))
        zf.writestr("b.tcx.gz", gzip.compress(make_tcx(37, start=START + timedelta(days=37))))
    assert upload("sorties.zip", buf.getvalue(), sport="mtb")["imported"] == 2


def test_nothing_to_draw_is_said_not_stored(upload):
    """An indoor session used to be stored as an activity without geometry and
    announced as imported."""
    indoor = upload("home-trainer.tcx", make_tcx(1, start=START, positions=False), sport="road")
    assert (indoor["imported"], indoor["skipped"], _codes(indoor)) == (0, 1, ["no_track"])
    empty = upload("vide.gpx", make_gpx("x", 1, start=START, n=0), sport="road")
    assert (empty["imported"], _codes(empty)) == (0, ["no_track"])


def test_corrupted_files_are_reported(upload):
    assert _codes(upload("a.tcx", b"<TrainingCenterDatabase><Act", sport="road")) == ["unreadable"]
    assert _codes(upload("a.fit.gz", b"not gzip", sport="road")) == ["unreadable"]


def test_a_gzipped_file_is_archived_under_the_name_of_its_content(upload, monkeypatch):
    kept: list[tuple[str, bytes]] = []
    monkeypatch.setattr("app.api.imports.archive_gpx", lambda _u, _a, name, content: kept.append((name, content)))
    raw = make_tcx(41, start=START + timedelta(days=41))
    assert upload("Sortie.tcx.gz", gzip.compress(raw), sport="road")["imported"] == 1
    assert kept == [("Sortie.tcx", raw)]


def test_a_gzipped_file_too_large_once_open_is_said_too_large(client, auth_headers, monkeypatch):
    monkeypatch.setattr(gpx_service, "MAX_GPX_SIZE", 5_000)
    content = gzip.compress(b"<gpx>" + b" " * 50_000)
    resp = client.post("/imports/files", headers=auth_headers, files={"file": ("a.gpx.gz", content)})
    assert (resp.status_code, "too large" in resp.json()["detail"]) == (413, True)
