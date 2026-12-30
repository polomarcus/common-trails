"""TCX parser (Garmin Training Center XML).

Garmin Connect, older Garmin / Polar / Suunto tools and Strava exports (the
original file of a ride, ``activities/<id>.tcx.gz``) still produce it. Read as a
stream: a TCX spends ~700 bytes per point, an in-memory tree would not fit the
web instance.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
from datetime import UTC, datetime

import defusedxml.ElementTree as safe_et
import gpxpy.geo

from app.services.gpx import (
    MAX_GPX_COORDS,
    MAX_GPX_XML_TAGS,
    TraceTooDenseError,
    _coord_is_valid,
    _sanitize_track_type,
    _smoothed_elevation_gain,
    gpx_track_type_skip_or_sport,
    parse_slot,
    too_many_coords_message,
)
from app.services.trace_files import ParsedTrace

log = logging.getLogger(__name__)

SKIP_OUT_OF_SCOPE = "TCX_SPORT_OUT_OF_SCOPE"
SKIP_PLANNED = "TCX_PLANNED_ROUTE"
SKIP_SEVERAL = "TCX_SEVERAL_ACTIVITIES"

# A real TCX nests about ten levels. Deeper is a file made to be slow to read.
_MAX_DEPTH = 100

# Apps that only produce SIMULATED rides, some on real roads with real
# coordinates: the recording app is then the only signal. Compared without
# spaces nor case with the file's ``<Creator>`` / ``<Author>`` names.
_VIRTUAL_APPS: tuple[str, ...] = (
    "zwift", "rouvy", "fulgaz", "kinomap", "bkool", "trainerroad",
    "sufferfest", "mywhoosh", "virtualtraining",
)

# ``Sport`` is one of Running / Biking / Other in the schema.
_NAMES = {"biking": "Cycling", "running": "Running"}


def check_tcx_bounds(content: bytes) -> None:
    """Same caps as :func:`app.services.gpx.check_gpx_bounds`, on raw bytes."""
    points = content.count(b"<Trackpoint>")
    if points > MAX_GPX_COORDS:
        raise TraceTooDenseError(too_many_coords_message(points))
    tags = content.count(b"<")
    if tags > MAX_GPX_XML_TAGS:
        raise TraceTooDenseError(
            f"TCX has too many XML elements ({tags} > {MAX_GPX_XML_TAGS}); "
            "split or simplify the trace"
        )


def parse_tcx(content: bytes, *, bounded: bool = True) -> ParsedTrace:
    """Parse TCX bytes into one activity (same shape as ``parse_gpx``).

    Only ``<Activities>`` are rides. A file holding just ``<Courses>`` is a
    planned route, with made-up times: it is skipped. So is a file with several
    recorded activities (an old Training Center history): merged into one line
    they would draw rides nobody did.
    """
    if not bounded:
        return _parse(content)
    check_tcx_bounds(content)
    with parse_slot():
        return _parse(content)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _child_text(elem, name: str) -> str | None:
    for child in elem:
        if _local(child.tag) == name:
            return child.text
    return None


def _number(text: str | None) -> float | None:
    try:
        return float(text) if text else None
    except ValueError:
        return None


def _time(text: str | None) -> datetime | None:
    """Aware UTC datetime, or None when absent, unreadable or implausible
    (a device without a clock fix writes 1970 or 2099)."""
    try:
        parsed = datetime.fromisoformat((text or "").strip())
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed if 2000 <= parsed.year <= datetime.now(UTC).year + 1 else None


def _position(trackpoint) -> tuple[float | None, float | None]:
    for child in trackpoint:
        if _local(child.tag) == "Position":
            return (
                _number(_child_text(child, "LatitudeDegrees")),
                _number(_child_text(child, "LongitudeDegrees")),
            )
    return None, None


def _parse(content: bytes) -> ParsedTrace:
    coords: list[list[float]] = []
    elevations: list[float | None] = []
    distance_m = 0.0
    invalid_point_count = 0
    activity_date: datetime | None = None
    fallback_date: datetime | None = None
    sport_attr: str | None = None
    apps: list[str] = []
    located_activities = 0
    current_has_position = False
    has_course = False
    in_course = in_activity = 0  # open ancestors of that name
    path: list[str] = []

    # Strava's exported .tcx start with spaces, which XML forbids before the
    # declaration: every one of them would be refused as corrupted.
    stream = io.BytesIO(content.lstrip())
    for event, elem in safe_et.iterparse(stream, events=("start", "end")):
        tag = _local(elem.tag)
        if event == "start":
            path.append(tag)
            if len(path) > _MAX_DEPTH:
                raise ValueError("TCX nested too deep")
            if tag == "Activity":
                in_activity += 1
                current_has_position = False
                current_sport = elem.get("Sport")
            elif tag == "Course":
                in_course += 1
                has_course = True
            continue
        path.pop()
        in_activity -= tag == "Activity"
        in_course -= tag == "Course"
        if tag in ("Course", "Track", "Lap"):
            elem.clear()
            continue
        if in_course:
            continue
        if tag == "Id" and path[-1:] == ["Activity"] and fallback_date is None:
            fallback_date = _time(elem.text)
        elif tag == "Name" and path[-1:] in (["Creator"], ["Author"]):
            apps.append((elem.text or "").replace(" ", "").lower())
        elif tag == "Trackpoint" and in_activity:
            lat, lon = _position(elem)
            ele = _number(_child_text(elem, "AltitudeMeters"))
            when = _child_text(elem, "Time") if activity_date is None else None
            elem.clear()
            if lat is None or lon is None:
                continue  # indoor or no fix yet
            # Null Island: a device that writes its missing fix as zeros.
            if (lat == 0 and lon == 0) or not _coord_is_valid(lat, lon, ele):
                invalid_point_count += 1
                continue
            if not current_has_position:
                current_has_position = True
                located_activities += 1
                if located_activities > 1:
                    break
                sport_attr = current_sport
            if activity_date is None:
                activity_date = _time(when)
            if coords:
                prev = coords[-1]
                distance_m += gpxpy.geo.distance(
                    prev[1], prev[0], elevations[-1], lat, lon, ele,
                ) or 0.0
            coords.append([lon, lat] if ele is None else [lon, lat, ele])
            elevations.append(ele)

    # Uniformly 2D or 3D, like the other parsers.
    if any(ele is None for ele in elevations):
        coords = [[c[0], c[1]] for c in coords]

    sport, out_of_scope = gpx_track_type_skip_or_sport(sport_attr)
    elevation_gain_m = _smoothed_elevation_gain(elevations)
    result: ParsedTrace = {
        "name": _NAMES.get((sport_attr or "").strip().lower(), "TCX activity"),
        "geometry_geojson": (
            json.dumps({"type": "LineString", "coordinates": coords}) if coords else None
        ),
        "distance_m": distance_m or None,
        "elevation_gain_m": elevation_gain_m or None,
        # Of the bytes as given, like the other parsers.
        "file_hash": hashlib.sha256(content).hexdigest(),
        "coord_count": len(coords),
        "invalid_point_count": invalid_point_count,
        "activity_date": activity_date or fallback_date,
        # When the rider pressed start (``<Id>``), even if the GPS fix came later:
        # what Garmin's own summary says of the ride (garmin_connect.py).
        "start_time": fallback_date or activity_date,
        # "Biking" says nothing of road, gravel or MTB: left to the caller's
        # cascade, exactly like a GPX typed "biking".
        "sport": sport,
    }
    virtual = next((app for app in _VIRTUAL_APPS if any(app in name for name in apps)), None)
    if located_activities > 1:
        result["skip_reason"] = "TCX file with several activities: export them one by one"
        result["skip_code"] = SKIP_SEVERAL
    elif has_course and not coords:
        result["skip_reason"] = "TCX course (planned route), not a recorded activity"
        result["skip_code"] = SKIP_PLANNED
    elif virtual or out_of_scope:
        what = f"recorded by virtual platform '{virtual}'" if virtual else (
            f"sport {_sanitize_track_type(sport_attr)!r}"
        )
        result["skip_reason"] = f"TCX {what} is out of scope for the community heatmap"
        result["skip_code"] = SKIP_OUT_OF_SCOPE
    return result
