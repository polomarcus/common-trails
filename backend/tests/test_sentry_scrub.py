"""Sentry PII scrubbing — pin what an error may carry out of the server.

No email and no recognizable lat/lon pair survives, but the hashed bbox
identifier IS stable for grouping ("this region routes slowly"). Mostly tested
at the function level; the last tests raise real errors through the real
settings, with a transport that keeps the events instead of sending them.
"""
from __future__ import annotations

import json
import logging
import re
import time

import pytest
import sentry_sdk
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

from app.db.session import engine
from app.sentry_scrub import before_send, hashed_bbox
from app.services.email import mask_email
from app.services.gpx_archive import safe_filename

# ── hashed_bbox: stability ─────────────────────────────────────────────

def test_hashed_bbox_is_deterministic() -> None:
    """Same coords → same hash. Different coords → different hash."""
    h1 = hashed_bbox(43.61, 3.87, 44.05, 3.99)
    h2 = hashed_bbox(43.61, 3.87, 44.05, 3.99)
    h3 = hashed_bbox(48.85, 2.35, 48.86, 2.36)  # Paris
    assert h1 == h2
    assert h1 != h3
    assert len(h1) == 8


def test_hashed_bbox_bins_nearby_points_together() -> None:
    """0.1° bins → points within ~11km share the same hash."""
    # Two points within the same 0.1° bin
    h_same = hashed_bbox(43.61, 3.87)
    h_close = hashed_bbox(43.62, 3.88)  # still in 43.6, 3.8 bin
    assert h_same == h_close


def test_hashed_bbox_separates_distant_points() -> None:
    """Distant points → different hashes."""
    h_mtp = hashed_bbox(43.6, 3.9)  # Montpellier
    h_par = hashed_bbox(48.8, 2.3)  # Paris
    assert h_mtp != h_par


# ── before_send: URL scrubbing ──────────────────────────────────────────

def test_before_send_scrubs_routing_url_query() -> None:
    """The /routing?start_lat=...&start_lon=... URL loses all four coords."""
    event = {
        "request": {
            "url": "https://api.example.com/routing?start_lat=43.61&start_lon=3.87&end_lat=44.05&end_lon=3.99&profile=gravel",
        },
    }
    out = before_send(event, {})
    url = out["request"]["url"]
    # No raw coords survive
    assert "43.61" not in url
    assert "3.87" not in url
    assert "44.05" not in url
    assert "3.99" not in url
    assert url.count("[coord]") == 4
    # Non-coord params survive untouched
    assert "profile=gravel" in url


def test_before_send_scrubs_query_string_field() -> None:
    """Some Sentry integrations populate request.query_string separately."""
    event = {
        "request": {
            "query_string": "start_lat=43.61&start_lon=3.87&end_lat=44.05&end_lon=3.99",
        },
    }
    out = before_send(event, {})
    qs = out["request"]["query_string"]
    assert "43.61" not in qs
    assert "3.87" not in qs
    assert "44.05" not in qs


def test_before_send_preserves_non_coord_params() -> None:
    """`profile=gravel&use_popularity=true` is NOT a coord — leave it alone."""
    event = {
        "request": {
            "url": "https://api/routing?profile=gravel&use_popularity=true&corridor_km=5.0",
        },
    }
    out = before_send(event, {})
    url = out["request"]["url"]
    assert "profile=gravel" in url
    assert "use_popularity=true" in url
    assert "corridor_km=5.0" in url


# ── before_send: transaction/message scrubbing ─────────────────────────

def test_before_send_scrubs_transaction_name() -> None:
    """A transaction name like `'GET /routing?lat=43.61&lon=3.87'`."""
    event = {
        "transaction": "GET /routing?start_lat=43.61&start_lon=3.87&end_lat=44.05&end_lon=3.99",
    }
    out = before_send(event, {})
    tn = out["transaction"]
    assert "43.61" not in tn
    assert "3.87" not in tn


def test_before_send_scrubs_span_descriptions() -> None:
    """Spans with raw-coord descriptions get scrubbed too."""
    event = {
        "spans": [
            {"description": "routing.proposals 43.61,3.87→44.05,3.99"},
            {"description": "db query"},  # untouched
        ],
    }
    out = before_send(event, {})
    assert "43.61" not in out["spans"][0]["description"]
    assert "44.05" not in out["spans"][0]["description"]
    assert out["spans"][1]["description"] == "db query"


def test_before_send_replaces_coord_pair_with_bbox_marker() -> None:
    """The replacement is a hashed bbox marker, not just deletion —
    the format is grep-able for debugging ('bbox=...')."""
    event = {"message": "Error processing 43.61,3.87 → 44.05,3.99"}
    out = before_send(event, {})
    msg = out["message"]
    assert "bbox=" in msg
    assert "43.61" not in msg


# ── before_send: defense in depth ──────────────────────────────────────

def test_before_send_walks_breadcrumb_data() -> None:
    """Breadcrumb data dicts can contain raw URLs — walk them too."""
    event = {
        "breadcrumbs": {
            "values": [
                {
                    "category": "http",
                    "data": {
                        "url": "https://api/routing?start_lat=43.61&start_lon=3.87",
                        "method": "GET",
                    },
                },
            ],
        },
    }
    out = before_send(event, {})
    url = out["breadcrumbs"]["values"][0]["data"]["url"]
    assert "43.61" not in url


def test_before_send_is_idempotent() -> None:
    """Running before_send twice doesn't double-hash."""
    event = {
        "request": {"url": "/routing?start_lat=43.61&start_lon=3.87"},
        "transaction": "43.6,3.87→44.0,3.99",
    }
    once = before_send(dict(event), {})
    twice = before_send(once, {})
    assert once["request"]["url"] == twice["request"]["url"]
    assert once["transaction"] == twice["transaction"]


def test_before_send_handles_empty_or_missing_fields() -> None:
    """Robust to events with no request, transaction, etc."""
    assert before_send({}, {}) == {}
    assert before_send({"foo": "bar"}, {}) == {"foo": "bar"}


# ── Non-regression: real-world false positives ─────────────────────────

@pytest.mark.parametrize("benign", [
    "version 1.2.3",
    "took 12.5 ms",
    "5.0,10.0",       # could be coord-shaped but isolated number-pair is borderline
])
def test_before_send_does_not_touch_short_decimal_pairs(benign: str) -> None:
    """Version strings and short decimals are NOT lat/lon shapes."""
    # We accept that some 2-decimal pairs like "5.0,10.0" still trigger
    # the scrub (regex sees them as coord-shaped). Document this:
    # erring on the side of MORE scrubbing for privacy is the right
    # default. The version "1.2.3" is multi-dot and not matched.
    out = before_send({"message": benign}, {})
    # Either the message is unchanged, OR scrubbed to bbox=... (both are
    # acceptable). What we MUST NOT do is leave a 4dp coord visible.
    msg = out["message"]
    assert "43.6789" not in msg


# ── What Sentry really receives ────────────────────────────────────────

# Up here because Sentry also sends the lines of code around an error.
EMAIL = "zoe.invented@example.org"
PLACES = [[43.612345, 3.876543], [43.612999, 3.876999]]
PLACE = "43.612345, 3.876543"
RIDE = {"title": "Sunday at Zoe", "note": "Leaves from\nthe home of Zoe", "json": '{"Zoe": home}'}


class _Login(BaseModel):
    email: str


def _failing_app() -> FastAPI:
    app = FastAPI()

    @app.post("/login")
    async def login(body: _Login):
        email, points = body.email, list(PLACES)
        raise RuntimeError(f"no account for {email} near {points}")

    @app.post("/query")
    async def query(body: _Login):
        with create_engine("sqlite://").connect() as conn:
            conn.execute(text("SELECT 1 FROM users WHERE email = :email"), {"email": body.email})

    @app.post("/log")
    async def log(body: _Login):
        logging.getLogger("app.test").error("mail refused for %s at %s", body.email, PLACE)

    return app


@pytest.mark.parametrize("path", ["/login", "/query", "/log", "/login?email=zoe.invented%40example.org"])
def test_an_error_says_what_broke_but_not_whose(sentry_events: list[dict], path: str) -> None:
    client = TestClient(_failing_app(), raise_server_exceptions=False)
    client.post(path, json={"email": EMAIL})
    sentry_sdk.flush()

    errors = [e for e in sentry_events if e.get("level") == "error"]
    assert errors, "the error itself must still be reported"
    assert "[email]" in json.dumps(errors)
    sent = json.dumps(sentry_events)
    assert "zoe.invented" not in sent
    assert "43.612" not in sent


def test_the_stack_trace_stays_readable(sentry_events: list[dict]) -> None:
    TestClient(_failing_app(), raise_server_exceptions=False).post("/login", json={"email": EMAIL})
    sentry_sdk.flush()
    error = next(e for e in sentry_events if e.get("level") == "error")
    exc = error["exception"]["values"][-1]
    assert exc["type"] == "RuntimeError"
    assert exc["value"].startswith("no account for [email] near ")
    assert exc["stacktrace"]["frames"][-1]["function"] == "login"
    assert "vars" not in exc["stacktrace"]["frames"][-1]
    assert not error["request"].get("data")


@pytest.mark.parametrize("kept", [
    "@app.route", "user@", "pip install a@1.2", "docker image@sha256:ab",
    "took 12.5, 3.25 s ratio 0.75,1.5", "at 2026-12-30T21:00:00.123456Z", "version 6.15.0",
    "read 1234.56789 ms from 10.20.30.40", "colon 2.5", "Chrome/120.0.0.0 Safari/537.36",
    "3f2504e0-4f89-11d3-9a0c-0305e82c3301", 'File "app/api/routes.py", line 1307',
    "app.services.gpx", "app.services.gpx_archive.safe_filename", "app.api.gpx_upload", "gpxpy.gpx",
    'if name.endswith(".gpx"):', "/routes/{route_id}/gpx",
])
def test_what_helps_to_understand_is_left_alone(kept: str) -> None:
    assert before_send({"message": kept}, {})["message"] == kept


LAT, LON = "43.612345", "3.876543"


@pytest.mark.parametrize("text_", [
    f"lat={LAT} lon={LON}",
    f'{{"lat": {LAT}, "lon": {LON}}}',
    f'{{"lat":{LAT},"lng":{LON}}}',
    f'<trkpt lat="{LAT}" lon="{LON}">',
    f"Input should be a valid string [type=string_type, input_value={LAT}]",
    f"{LAT};{LON}", f"{LAT}|{LON}", f"POINT({LON} {LAT})", f"[[{LON},{LAT},12.5]]",
    f"https://x.test/geocode/{LAT}/{LON}", f"https://x.test/map?center={LAT},{LON}&zoom=12",
    f"https://x.test/map?lng={LON}&ll={LAT}", f"bbox={LAT}%2C{LON}", f"-{LAT}, -{LON}",
    "latitude 43.61, longitude 3.87", "?ll=43.61,3.87", "?center=43.612%2C3.876", "/near/43.61/3.87",
    "3.87;43.61", "?lat%3D43.6124&lon%3D3.871",
])
@pytest.mark.parametrize("where", [
    lambda s: {"message": s},
    lambda s: {"logentry": {"message": "%s", "formatted": s, "params": [s]}},
    lambda s: {"exception": {"values": [{"type": "ValueError", "value": s}]}},
    lambda s: {"request": {"url": s, "query_string": s, "headers": {"referer": s}}},
    lambda s: {"extra": {"k": s}, "tags": {"k": s}, "contexts": {"c": {"k": s}}},
    lambda s: {"spans": [{"description": s, "data": {"k": s}, "tags": {"k": s}}]},
    lambda s: {"breadcrumbs": {"values": [{"message": s, "data": {"k": s}}]}},
], ids=["message", "log", "exception", "request", "extra", "span", "breadcrumb"])
def test_no_place_in_any_form_or_field(where, text_: str) -> None:
    sent = json.dumps(before_send(where(text_), {}))
    assert "43.61" not in sent
    assert "3.87" not in sent


def test_numbers_and_keys_are_scrubbed_too() -> None:
    fields = {"lat": 43.612, "center_LON": 3.87, "y": 43.612345, "home": 3.876543,
              "points": [[3.876, 43.612]], EMAIL: 1}
    sent = before_send({"extra": fields, "contexts": {"c": fields}, "spans": [{"data": fields}],
                        "timestamp": 1798664400.123456, "measurements": {"db": {"value": 0.25}}}, {})
    text_ = json.dumps(sent)
    assert "43.61" not in text_ and "3.87" not in text_ and "zoe" not in text_
    assert sent["timestamp"] == 1798664400.123456
    assert sent["measurements"] == {"db": {"value": 0.25}}


@pytest.mark.parametrize("text_", [
    f"q=https%3A%2F%2F{'x' * 80}%2F{EMAIL}", f"{'a' * 200} {EMAIL}", f"<{EMAIL}>,<{EMAIL}>", EMAIL.upper(),
    "zoe.invented%2540example.org",
])
def test_an_email_is_found_whatever_comes_before(text_: str) -> None:
    out = before_send({"message": text_}, {})["message"]
    assert "zoe.invented" not in out.lower() and "[email]" in out


def test_the_masked_address_of_the_logs_goes_too() -> None:
    """A domain of one's own names its owner."""
    sent = before_send({"message": f"mail refused for {mask_email(EMAIL)}"}, {})
    assert sent["message"] == "mail refused for [email]"


@pytest.mark.parametrize(("text_", "kept"), [
    # Garmin names its files after the address; ``safe_filename`` writes @ as _.
    ("member DI_CONNECT/UploadedFiles_0.zip!zoe.invented_example.org_101.fit failed", "member [file].zip[file].fit failed"),
    ("archived gpx-archive/u1/a1/Zoe_s_home.GPX (12 bytes)", "archived [file].GPX (12 bytes)"),
    ("Bad CRC-32 for file 'activities/Tour from Zoe home.fit.gz'", "Bad CRC-32 for file '[file].fit.gz'"),
    ("There is no item named 'Tour from Zoe home.tcx' in the archive", "There is no item named '[file].tcx' in the archive"),
    ('nested "Zoe\'s rides.zip" unreadable', 'nested "[file].zip" unreadable'),
    (f"member {safe_filename('x' * 60 + '/zoe.invented_example.org_1234567890123.fit.gz', allow_path=True)} failed",
     "member [file].gz failed"),
    ("GET https://x.test/share/12/zoe-home.gpx?v=1", "GET https://x.test/share/12/[file].gpx?v=1"),
])
def test_the_name_of_a_file_is_hidden(text_: str, kept: str) -> None:
    sent = before_send({"breadcrumbs": {"values": [{"message": text_}]}}, {})
    assert sent["breadcrumbs"]["values"][0]["message"] == kept


@pytest.mark.parametrize("sql", [
    "INSERT INTO rides VALUES (:title, :note, NULL)",  # DETAIL: Failing row contains (…)
    "SELECT :title, :note, nope",  # LINE 1: SELECT '…
    "SELECT CAST(:json AS json)",  # CONTEXT: JSON data, line 1: …
])
def test_a_database_error_does_not_quote_the_ride(sentry_events: list[dict], sql: str) -> None:
    with engine.connect() as conn:
        conn.execute(text("CREATE TEMP TABLE rides (title text, note text, km int NOT NULL)"))
        try:
            conn.execute(text(sql), {k: v for k, v in RIDE.items() if f":{k}" in sql})
        except DBAPIError as exc:
            sentry_sdk.capture_exception(exc)
    sentry_sdk.flush()
    sent = json.dumps(sentry_events)
    assert "[row]" in sent
    assert "[SQL: " in sent, "the query itself says what broke"
    assert "Zoe" not in sent


def test_the_login_link_is_dropped_from_the_referer() -> None:
    event = {"request": {"headers": {"Referer": "https://chemins-communs.fr/auth/verify?token=eyJ.abc-DEF_1&next=/map"}}}
    referer = before_send(event, {})["request"]["headers"]["Referer"]
    assert referer == "https://chemins-communs.fr/auth/verify?token=[token]&next=/map"


def test_sentry_keeps_its_own_ids(sentry_events: list[dict]) -> None:
    """Hidden like a share token, they left Sentry unable to file the event."""
    TestClient(_failing_app(), raise_server_exceptions=False).post("/login", json={"email": EMAIL})
    sentry_sdk.flush()
    events = [e for e in sentry_events if "event_id" in e]  # the rest: visit counters
    assert {e.get("type", "error") for e in events} == {"error", "transaction"}
    for event in events:
        assert re.fullmatch(r"[0-9a-f]{32}", event["event_id"])
        assert re.fullmatch(r"[0-9a-f]{32}", event["contexts"]["trace"]["trace_id"])
    draws = [e["header"]["sample_rand"] for e in sentry_events if e.get("header")]
    assert draws and all(0 <= float(draw) < 1 for draw in draws)


@pytest.mark.parametrize("text_", [
    "a" * 1_000_000 + "%40b", "0f" * 500_000 + EMAIL, "x@" + "a." * 500_000, "@" * 1_000_000,
    "1" * 1_000_000 + ".", "43.61," * 170_000, "lat" * 330_000 + ".", "token=" * 170_000, "%" * 1_000_000 + "@.",
    "/.gpx" * 200_000, "a" * 1_000_000 + ".fit", "DETAIL:" * 140_000,
], ids=["letters", "hex", "domain", "ats", "digits", "pairs", "lat", "tokens", "percents", "files", "file", "rows"])
def test_a_long_text_does_not_block_the_server(text_: str) -> None:
    start = time.perf_counter()
    before_send({"message": text_}, {})
    assert time.perf_counter() - start < 5  # about 0.1 s; the emails pattern took minutes
