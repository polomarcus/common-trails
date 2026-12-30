"""GPX file of a route: what the download button and gpx.studio both get."""
from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import dataclass
from urllib.parse import quote
from xml.sax.saxutils import escape, quoteattr

_ICON_EMOJI = {
    "water": "💧", "food": "🍽️", "viewpoint": "👁️", "danger": "⚠️",
    "info": "ℹ️", "photo": "📸", "shelter": "⛺", "bike-shop": "🔧",
}

DEFAULT_NAME = "itineraire"

# Characters XML 1.0 forbids, even escaped: one of them and no app opens the file.
_NOT_XML = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")


@dataclass(frozen=True)
class RouteWaypoint:
    lon: float
    lat: float
    icon: str
    text: str | None = None


def _xml_text(value: str) -> str:
    return escape(_NOT_XML.sub("", value))


def _is_point(pt: object) -> bool:
    return isinstance(pt, list) and len(pt) >= 2 and all(isinstance(v, (int, float)) for v in pt[:2])


def _lines(geometry_geojson: str) -> list[list[list[float]]]:
    """The parts of a stored geometry; anything that is not a line gives none."""
    try:
        geojson = json.loads(geometry_geojson)
        coords = geojson.get("coordinates") or []
        parts = {"LineString": [coords], "MultiLineString": coords}.get(geojson.get("type"), [])
        return [[pt for pt in part if _is_point(pt)] for part in parts]
    except (ValueError, AttributeError, TypeError):
        return []


def _has_elevation(lines: list[list[list[float]]]) -> bool:
    """False when every altitude is missing or 0 (= unknown): a GPS would then
    show a flat ride at sea level instead of computing the profile itself."""
    return any(len(pt) > 2 and pt[2] for line in lines for pt in line)


def build_route_gpx(name: str | None, geometry_geojson: str, waypoints: Sequence[RouteWaypoint] = ()) -> str:
    """GPX 1.1 document. A geometry without a line gives a track without points."""
    lines = _lines(geometry_geojson)
    with_ele = _has_elevation(lines)

    def point(pt: list[float]) -> str:
        ele = f"<ele>{pt[2]}</ele>" if with_ele and len(pt) > 2 and pt[2] is not None else ""
        return f'      <trkpt lat="{pt[1]}" lon="{pt[0]}">{ele}</trkpt>'

    title = _xml_text(name or "") or DEFAULT_NAME
    out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Chemins Communs" xmlns="http://www.topografix.com/GPX/1/1">',
        f"  <metadata><name>{title}</name></metadata>",
    ]
    for wpt in waypoints:
        label = _xml_text(f"{_ICON_EMOJI.get(wpt.icon, '')} {wpt.text or wpt.icon}".strip())
        out.append(
            f"  <wpt lat={quoteattr(str(wpt.lat))} lon={quoteattr(str(wpt.lon))}>"
            f"<name>{label}</name><type>{_xml_text(wpt.icon)}</type></wpt>"
        )
    out += ["  <trk>", f"    <name>{title}</name>"]
    for line in lines:
        out += ["    <trkseg>", *(point(pt) for pt in line), "    </trkseg>"]
    out += ["  </trk>", "</gpx>"]
    return "\n".join(out)


def gpx_content_disposition(name: str | None) -> str:
    """Download name of the file. The user's name goes in the RFC 5987 form only:
    a header is latin-1, so an emoji in the plain form made the download a 500."""
    clean = "".join(c if c.isalnum() or c in " -_" else " " for c in name or "")
    slug = "_".join(clean.split())[:60] or DEFAULT_NAME
    return f"attachment; filename=\"{DEFAULT_NAME}.gpx\"; filename*=UTF-8''{quote(slug)}.gpx"
