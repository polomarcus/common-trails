"""The community heatmap as a layer for route planners — what is computed on
request, next to the files the build publishes (``app/api/public_tiles.py``
relays those and calls :func:`resolve` first).

Three kinds of URL under the public tiles base (``https://chemins-communs.fr/tiles``):

* ``calque/<calque>/style.json`` — a MapLibre style: one thin line layer in the
  site's hue, filtered to the calque's sports. gpx.studio accepts a "MapLibre
  style JSON" as a custom overlay and draws it as VECTOR: crisp at every zoom,
  no tile pyramid needed.
* ``calque/vector/{z}/{x}/{y}.pbf`` — the vector tile that style reads, taken
  out of the published ``heatmap-display.pmtiles`` (one byte-range read, like
  the site's own map does through the relay).
* ``raster-<calque>/{z}/{x}/{y}.png`` ABOVE the pyramid's top zoom — drawn on
  request from the deepest vector tile of the same PMTiles, with the pyramid's
  own renderer (same look, line widths of the zoom asked for). Planners with
  no "max zoom" setting (VisuGPX, Leaflet without ``maxNativeZoom``) ask for
  z15-z18 tiles that the build does not render: a 404 there made the overlay
  vanish as soon as one zoomed in to trace, and enlarging the last pyramid
  tile instead turns thin lines into wide blurred bands (tried: 4x at z16).
  Only these deep tiles are drawn here — they are small (a z15 vector tile is
  a few KB); the heavy low zooms stay pre-rendered files.

Nothing here reads the database or needs credentials: the inputs are public
objects, read through the relay's anonymous store.
"""

from __future__ import annotations

import gzip
import json
import os
import re
import struct
import zlib
from dataclasses import dataclass

from app.services import mvt_raster, pmtiles_reader
from app.services.heatmap_raster import (
    HEAT_RAMP_STOPS,
    LINE_OPACITY_STOPS,
    LINE_WIDTH_STOPS,
    LINE_WIDTH_ZOOM_BASE,
    SCORE_STOPS,
    TILE_PX,
    draw_lines_png,
)

SOURCE_ID = "chemins-communs"
SOURCE_LAYER = "trails"  # the PMTiles layer the site draws (build_pmtiles / tippecanoe -L)
# Same as the site's own source spec (community-heatmap-layers.ts): the client
# over-zooms the z14 vector tile, which stays sharp.
VECTOR_MIN_ZOOM = 6
VECTOR_MAX_ZOOM = 14
# Deepest raster zoom answered. 20 = gpx.studio's default "Max zoom": a layer
# added without touching that field still shows at every zoom.
RASTER_OVERZOOM_MAX = 20
ATTRIBUTION = '© <a href="https://chemins-communs.fr">CHEMINS COMMUNS</a> contributors — ODbL 1.0'

# A new build replaces the PMTiles: an hour bounds how long a planner keeps a
# tile of a since-deleted trace, like the raster tiles' own cache.
TILE_CACHE = "public, max-age=3600"
STYLE_CACHE = "public, max-age=3600"

_STYLE_RE = re.compile(r"^calque/([a-z]+)/style\.json$")
_VECTOR_RE = re.compile(r"^calque/vector/(\d{1,2})/(\d{1,8})/(\d{1,8})\.pbf$")
_RASTER_RE = re.compile(r"^raster-([a-z]+)/(\d{1,2})/(\d{1,8})/(\d{1,8})\.png$")


@dataclass(frozen=True)
class Computed:
    """A response computed here (the relay adds CORS + security headers)."""

    status: int
    body: bytes = b""
    content_type: str = "text/plain"
    cache_control: str = "no-store"
    etag: str | None = None
    content_encoding: str | None = None


_NOT_FOUND = Computed(404, b"Not found")


def _calques() -> tuple[str, ...]:
    from app.jobs.build_pmtiles import _CALQUE_SPORTS

    return _CALQUE_SPORTS


def _pmtiles_name() -> str:
    from app.jobs.build_pmtiles import _MUTABLE_NAME

    return _MUTABLE_NAME


def raster_native_max_zoom() -> int:
    from app.jobs.build_pmtiles import calque_max_zoom

    return calque_max_zoom()


# ── MapLibre style ───────────────────────────────────────────────────────────


def _by_score(values: tuple[float, ...]) -> list:
    expr: list = ["interpolate", ["linear"], ["get", "heat_score"]]
    for score, value in zip(SCORE_STOPS, values, strict=True):
        expr += [score, value]
    return expr


def build_style(calque: str, tiles_url: str) -> dict:
    """MapLibre style of one calque: the site's line layer
    (``communityTrailsLineLayerSpec`` — same colour, opacity and width ramps),
    restricted to the calque's sports. No background layer: it is an overlay."""
    from app.jobs.build_pmtiles import calque_sport_filter

    colour: list = ["interpolate", ["linear"], ["get", "heat_score"]]
    for score, hex_colour in HEAT_RAMP_STOPS:
        colour += [score, hex_colour]
    width: list = ["interpolate", ["exponential", LINE_WIDTH_ZOOM_BASE], ["zoom"]]
    for zoom, values in LINE_WIDTH_STOPS:
        width += [zoom, _by_score(values)]
    return {
        "version": 8,
        "name": f"Chemins Communs — heatmap ({calque})",
        "sources": {
            SOURCE_ID: {
                "type": "vector",
                "tiles": [tiles_url],
                "minzoom": VECTOR_MIN_ZOOM,
                "maxzoom": VECTOR_MAX_ZOOM,
                "attribution": ATTRIBUTION,
            }
        },
        "layers": [
            {
                "id": f"chemins-communs-{calque}",
                "type": "line",
                "source": SOURCE_ID,
                "source-layer": SOURCE_LAYER,
                "filter": ["in", ["get", "sport"], ["literal", sorted(calque_sport_filter(calque))]],
                "layout": {"line-cap": "round", "line-join": "round"},
                "paint": {
                    "line-color": colour,
                    "line-opacity": _by_score(LINE_OPACITY_STOPS),
                    "line-width": width,
                },
            }
        ],
    }


def style_url(base_url: str, calque: str) -> str:
    return f"{base_url}/calque/{calque}/style.json"


def vector_tiles_url(base_url: str) -> str:
    return f"{base_url}/calque/vector/{{z}}/{{x}}/{{y}}.pbf"


# ── Raster above the pyramid ─────────────────────────────────────────────────

# Decoded deep vector tiles: one z15 tile feeds up to 4^5 raster tiles and a
# map view asks for a dozen of them at once. Only tiles that are small once
# stored are kept (a decoded tile is many times its stored size, and the web
# instance is small); empty ones are not worth a slot.
_decoded = pmtiles_reader._LRU(24)
_CACHEABLE_STORED_BYTES = 64 * 1024
# Part of the raster ETag: bump when the drawing changes, or a client would
# revalidate an old-look tile as "not modified" until the next build.
_RASTER_LOOK = 1
_transparent_png: bytes | None = None


def _transparent() -> bytes:
    global _transparent_png
    if _transparent_png is None:
        _transparent_png = mvt_raster.render_png(None, 0)
    return _transparent_png


def render_overzoom(
    features, extent: int, sports: set[str], zoom: int, dz: int, sub_x: int, sub_y: int,
) -> bytes | None:
    """PNG of the (sub_x, sub_y) cell of a 2^dz split of a decoded vector tile
    (``mvt_raster.decode_features``), for the ``sports`` of a calque."""
    scale = TILE_PX * (1 << dz) / extent
    ox, oy = sub_x * TILE_PX, sub_y * TILE_PX
    margin = 16  # px around the tile: keep lines whose stroke reaches into it
    lines = []
    for props, geoms in features:
        if props.get("sport") not in sports:
            continue
        score = props.get("heat_score")
        score = float(score) if isinstance(score, (int, float)) else 0.2
        for geom in geoms:
            pts = [(px * scale - ox, py * scale - oy) for px, py in geom]
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            if max(xs) < -margin or min(xs) > TILE_PX + margin:
                continue
            if max(ys) < -margin or min(ys) > TILE_PX + margin:
                continue
            lines.append((score, pts))
    return draw_lines_png(lines, zoom)


# ── Dispatch ─────────────────────────────────────────────────────────────────


def _in_grid(z: int, x: int, y: int) -> bool:
    return 0 <= x < (1 << z) and 0 <= y < (1 << z)


def resolve(name: str, store, meta_of, base_url: str, if_none_match: str = "") -> Computed | None:
    """Answer ``name`` if it is one of the computed URLs, else ``None`` (the
    relay then serves the bucket object of that name, as before).

    ``store.read(name, start, end, generation)`` and ``meta_of(name)`` are the
    relay's storage accessors. Blocking: call it from a worker thread.
    """
    m = _STYLE_RE.match(name)
    if m:
        calque = m.group(1)
        if calque not in _calques():
            return _NOT_FOUND
        body = json.dumps(build_style(calque, vector_tiles_url(base_url)), separators=(",", ":"))
        return Computed(200, body.encode("utf-8"), "application/json", STYLE_CACHE)

    m = _VECTOR_RE.match(name)
    if m:
        z, x, y = (int(g) for g in m.groups())
        if not (VECTOR_MIN_ZOOM <= z <= VECTOR_MAX_ZOOM + 1 and _in_grid(z, x, y)):
            return _NOT_FOUND
        return _vector_tile(store, meta_of, z, x, y)

    m = _RASTER_RE.match(name)
    if m:
        calque, z, x, y = m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4))
        native = raster_native_max_zoom()
        if calque not in _calques() or z <= native:
            return None  # a tile of the pyramid: a plain bucket object
        if z > RASTER_OVERZOOM_MAX or not _in_grid(z, x, y):
            return _NOT_FOUND
        return _overzoom_raster(store, meta_of, calque, z, x, y, if_none_match)
    return None


def _vector_tile(store, meta_of, z: int, x: int, y: int) -> Computed:
    name = _pmtiles_name()
    meta = meta_of(name)
    if meta is None:
        return _NOT_FOUND
    try:
        header, data = pmtiles_reader.get_tile(
            f"{name}@{meta.generation}",
            lambda start, end: store.read(name, start, end, meta.generation),
            z, x, y,
        )
    except pmtiles_reader.PMTilesError:
        return _NOT_FOUND
    etag = f'"{meta.generation}-{z}-{x}-{y}"'
    if not data:
        # Nothing ridden there: MapLibre takes 204 as an empty tile (a 404
        # would be logged as an error for every blank tile of the view).
        return Computed(204, cache_control=TILE_CACHE, etag=etag)
    return Computed(
        200, data, "application/vnd.mapbox-vector-tile", TILE_CACHE, etag,
        "gzip" if header.tile_compression == 2 else None,
    )


def _overzoom_raster(
    store, meta_of, calque: str, z: int, x: int, y: int, if_none_match: str = "",
) -> Computed:
    from app.jobs.build_pmtiles import calque_sport_filter

    name = _pmtiles_name()
    meta = meta_of(name)
    if meta is None:
        return _NOT_FOUND
    cache_key = f"{name}@{meta.generation}"
    etag = f'"{meta.generation}-{_RASTER_LOOK}-{calque}-{z}-{x}-{y}"'
    if if_none_match and etag in [t.strip() for t in if_none_match.split(",")]:
        return Computed(304, cache_control=TILE_CACHE, etag=etag)  # before any drawing

    def read(start, end):
        return store.read(name, start, end, meta.generation)

    try:
        src_z = min(z, pmtiles_reader.header_and_root(cache_key, read)[0].max_zoom)
        dz = z - src_z
        sx, sy = x >> dz, y >> dz
        decoded = _decoded.get((cache_key, src_z, sx, sy))
        if decoded is None:
            header, data = pmtiles_reader.get_tile(cache_key, read, src_z, sx, sy)
            stored = len(data or b"")
            if data and header.tile_compression == 2:
                data = gzip.decompress(data)
            decoded = mvt_raster.decode_features(data, SOURCE_LAYER) if data else (4096, [])
            if 0 < stored <= _CACHEABLE_STORED_BYTES:
                _decoded.put((cache_key, src_z, sx, sy), decoded)
    except (pmtiles_reader.PMTilesError, IndexError, ValueError, EOFError,
            struct.error, zlib.error, gzip.BadGzipFile):
        # An unreadable archive or tile: not a storage hiccup, nothing to retry.
        return _NOT_FOUND
    extent, features = decoded
    png = render_overzoom(
        features, extent, calque_sport_filter(calque), z, dz, x - (sx << dz), y - (sy << dz),
    )
    # Nothing ridden there: a transparent tile, not a 404 — the planner asked
    # for a zoom we said we serve.
    return Computed(200, png or _transparent(), "image/png", TILE_CACHE, etag)


def public_base_url(scheme: str, host: str, on_tiles_host: bool) -> str:
    """Base under which these URLs are reachable: the configured first-party
    base in prod (``HEATMAP_PUBLIC_BASE_URL``), else the request's own."""
    configured = os.environ.get("HEATMAP_PUBLIC_BASE_URL", "").strip().rstrip("/")
    if configured:
        return configured
    return f"{scheme}://{host}" if on_tiles_host else f"{scheme}://{host}/tiles"
