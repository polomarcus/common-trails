"""Raster MBTiles renderer for the heatmap export (PRD #391, Phase 2.5).

Renders bbox-clipped heat_edges as colored PNG tiles into a SQLite
MBTiles container, for consumption by raster-only viewers (Alpine
Quest, OruxMaps raster mode, Locus raster mode, Gaia GPS).

Why a hand-rolled raster pipeline rather than `mapbox-gl-native` or
`gdal+mapnik`? Both bring ~500 MB of native deps. Vector MBTiles
(Phase 2) reuses tippecanoe, which is already in the container.
Raster needs *some* renderer; the lightest path is Pillow (already
pinned for OG-card generation in `app/api/share.py`).

Pipeline:

1. Caller passes a list of heat-edge dicts (LineString geometry +
   user_count + sport) — the features of the raw-trace export.
2. For each `(z, x, y)` tile inside the bbox at zoom levels in
   ``ZOOM_LEVELS``, project the line segments into 256×256 pixel
   space and rasterise with ``PIL.ImageDraw``.
3. Write the resulting PNG bytes into the MBTiles SQLite container
   (XYZ → TMS Y-flip; MBTiles spec).

Time budget: at z10–z13 a 50 km × 50 km bbox covers ≤ ~64 tiles per
zoom. Rendering each tile is dominated by the Python loop projecting
~thousands of segments — empirically 50–500 ms per tile in dev.
Total budget: well under the 60 s synchronous build wall-clock that
the backend enforces.

If the heat_edges count is large enough that the wall-clock exceeds
the budget, the caller short-circuits to a 400 ("reduce bbox" hint)
— same UX as the vector MBTiles path in Phase 2.

The MBTiles SQLite schema follows the official spec:
https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md
"""
from __future__ import annotations

import io
import logging
import math
import sqlite3
import time
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

from PIL import Image, ImageDraw

log = logging.getLogger(__name__)

# Zoom levels rendered into the raster MBTiles. The PRD §2.2 calls for
# z6–z14 but rendering 9 zoom levels with Pillow blows the 60 s budget
# at non-trivial bboxes. Trade-off documented in the PRD: raster
# tileset is capped at z10–z13 (z10 ≈ overview at ~150 km, z13 ≈
# neighborhood detail). Phase 3 can extend the range if Persona B/C
# users request it.
DEFAULT_ZOOM_MIN = 10
DEFAULT_ZOOM_MAX = 13

# Tile size in pixels. 256 is the spec default and what Alpine Quest /
# OruxMaps assume by default.
TILE_PX = 256

# ── Look: the site's own (thin lines, one hue) ───────────────────────────────
#
# The tiles are an OVERLAY drawn on someone else's basemap (gpx.studio,
# VisuGPX): thin, semi-transparent lines, light pink = rare → burgundy =
# frequent, exactly the read of the site's map. The three ramps below MIRROR
# ``frontend/lib/community-heatmap-layers.ts`` (HEAT_RAMP_STOPS,
# LINE_OPACITY_RAMP, LINE_WIDTH_RAMP) —
# ``tests/test_calque_tiles.py::test_backend_ramps_mirror_the_site`` fails when
# they drift (CI mounts the frontend file for it). They replaced a
# five-colour green → magenta palette
# with 1-5 px opaque lines, which hid the road underneath and turned into
# solid blocks once a planner over-zoomed the tile.

# heat_score → colour.
HEAT_RAMP_STOPS: tuple[tuple[float, str], ...] = (
    (0.2, "#f5b3cf"), (0.4, "#e0619e"), (0.6, "#c2185b"),
    (0.75, "#8e0f4a"), (0.9, "#5c0a33"),
)
# The heat_score positions every width / opacity ramp is defined on.
SCORE_STOPS: tuple[float, ...] = (0.2, 0.45, 0.65, 0.85)
# heat_score → opacity (no zoom dependence).
LINE_OPACITY_STOPS: tuple[float, ...] = (0.5, 0.75, 0.9, 1.0)
# zoom → line width in px at each of SCORE_STOPS (exponential base 1.5 in zoom).
LINE_WIDTH_STOPS: tuple[tuple[int, tuple[float, ...]], ...] = (
    (8, (0.4, 0.55, 0.8, 1.2)),
    (10, (0.5, 0.7, 1.0, 1.5)),
    (13, (0.9, 1.3, 1.9, 2.8)),
    (16, (1.6, 2.3, 3.4, 4.6)),
    (18, (2.2, 3.2, 4.6, 6.0)),
)
LINE_WIDTH_ZOOM_BASE = 1.5

# Lines are drawn this many times larger, then downscaled: Pillow's line is
# not anti-aliased, and a hairline needs sub-pixel widths.
_SUPERSAMPLE = 2
_PALETTE_COLOURS = 64
# The tiles sit on a FULL-COLOUR basemap someone else chose (the site greys its
# own): a busy corridor is a bundle of traces that would otherwise be a solid
# band over the road and its name. Applied on top of the site's opacity ramp.
_OVERLAY_OPACITY = 0.8
# Thinnest line drawn, in tile px: below ~0.75 px a lone trace vanishes on a
# busy basemap (the site can go to 0.4 px because its own basemap is greyed).
_MIN_WIDTH_PX = 0.75

# Features without a ``heat_score`` (old artefacts, tests): the score a count
# stands for — 1-2 → rarest … 51+ → most frequent.
_SCORE_FOR_BUCKET: tuple[float, ...] = (0.0, 0.2, 0.4, 0.6, 0.75, 0.9)


def _bucket_for(user_count: int) -> int:
    """Map a count → popularity bucket 1..5 (0 for ``< 1``: nothing to draw)."""
    if user_count < 1:
        return 0
    if user_count <= 2:
        return 1
    if user_count <= 5:
        return 2
    if user_count <= 15:
        return 3
    if user_count <= 50:
        return 4
    return 5


def _lerp_stops(x: float, xs: tuple[float, ...], ys: tuple[float, ...]) -> float:
    """Piecewise-linear interpolation, clamped at both ends."""
    if x <= xs[0]:
        return ys[0]
    for i in range(1, len(xs)):
        if x <= xs[i]:
            t = (x - xs[i - 1]) / (xs[i] - xs[i - 1])
            return ys[i - 1] + t * (ys[i] - ys[i - 1])
    return ys[-1]


def _hex_rgb(colour: str) -> tuple[int, int, int]:
    return int(colour[1:3], 16), int(colour[3:5], 16), int(colour[5:7], 16)


_RAMP_X = tuple(pos for pos, _ in HEAT_RAMP_STOPS)
_RAMP_RGB = tuple(_hex_rgb(colour) for _, colour in HEAT_RAMP_STOPS)


def line_rgba(score: float) -> tuple[int, int, int, int]:
    """Colour + opacity of a line of that ``heat_score``."""
    rgb = tuple(
        round(_lerp_stops(score, _RAMP_X, tuple(c[i] for c in _RAMP_RGB)))
        for i in range(3)
    )
    alpha = round(255 * _lerp_stops(score, SCORE_STOPS, LINE_OPACITY_STOPS))
    return rgb[0], rgb[1], rgb[2], alpha


def line_width_px(zoom: float, score: float) -> float:
    """Width in tile px of a line of that ``heat_score`` at ``zoom`` (MapLibre
    ``["interpolate", ["exponential", 1.5], ["zoom"], …]`` semantics)."""
    stops = LINE_WIDTH_STOPS
    if zoom <= stops[0][0]:
        return _lerp_stops(score, SCORE_STOPS, stops[0][1])
    for (z0, w0), (z1, w1) in zip(stops, stops[1:], strict=False):
        if zoom <= z1:
            base = LINE_WIDTH_ZOOM_BASE
            t = (base ** (zoom - z0) - 1) / (base ** (z1 - z0) - 1)
            lo = _lerp_stops(score, SCORE_STOPS, w0)
            hi = _lerp_stops(score, SCORE_STOPS, w1)
            return lo + t * (hi - lo)
    return _lerp_stops(score, SCORE_STOPS, stops[-1][1])


# ── Web Mercator math ────────────────────────────────────────────────────────


def _lonlat_to_world_px(lon: float, lat: float, zoom: int) -> tuple[float, float]:
    """Project (lon, lat) → world-pixel coordinates at the given zoom.

    World pixel space at zoom Z has size ``(2**Z * TILE_PX)`` on each
    side; the standard slippy-map projection. Coordinates can be
    fractional — the caller subtracts the tile origin and clamps to
    pixel rounding.
    """
    siny = math.sin(math.radians(lat))
    # Clamp to avoid singular log near the poles (tile math is undefined
    # at |lat| ≥ 85.05113°).
    siny = max(min(siny, 0.9999), -0.9999)
    n = float(1 << zoom)
    px = (lon + 180.0) / 360.0 * n * TILE_PX
    py = (0.5 - math.log((1 + siny) / (1 - siny)) / (4 * math.pi)) * n * TILE_PX
    return px, py


def _tile_range_for_bbox(
    min_lon: float, min_lat: float, max_lon: float, max_lat: float, zoom: int,
) -> tuple[int, int, int, int]:
    """Return (x_min, y_min, x_max, y_max) XYZ tile indices covering bbox.

    Returned range is inclusive on both ends. Note XYZ Y axis goes
    *down* (Y=0 is the north edge); MBTiles flips to TMS (Y=0 south)
    at write time via :func:`xyz_to_tms_row`.
    """
    n = 1 << zoom
    px_minlon, py_maxlat = _lonlat_to_world_px(min_lon, max_lat, zoom)
    px_maxlon, py_minlat = _lonlat_to_world_px(max_lon, min_lat, zoom)
    x_min = max(0, int(px_minlon // TILE_PX))
    x_max = min(n - 1, int(px_maxlon // TILE_PX))
    y_min = max(0, int(py_maxlat // TILE_PX))
    y_max = min(n - 1, int(py_minlat // TILE_PX))
    return x_min, y_min, x_max, y_max


def xyz_to_tms_row(y: int, zoom: int) -> int:
    """Convert an XYZ tile Y to MBTiles TMS row (Y axis flip).

    MBTiles spec: rows count from the *bottom*, XYZ from the *top*.
    """
    return (1 << zoom) - 1 - y


# ── Rendering ────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class HeatEdge:
    """Minimal projection of a heat-edge feature (raw-trace export row).

    Frozen for safety; not all callers use it but the tests do (the
    integration test seeds tiny synthetic fixtures).
    """
    coords: tuple[tuple[float, float], ...]  # ((lon, lat), ...)
    user_count: int
    sport: str = "all"
    # The build's popularity score (0..1) — what the site colours by. ``None``
    # → derived from ``user_count`` (see ``score``).
    heat_score: float | None = None

    @property
    def score(self) -> float:
        if self.heat_score is not None:
            return self.heat_score
        return _SCORE_FOR_BUCKET[_bucket_for(self.user_count)]

    @classmethod
    def from_edge_dict(cls, edge: dict) -> HeatEdge:
        geom = edge.get("geometry") or {}
        coords_raw = geom.get("coordinates") or []
        pts: list[tuple[float, float]] = []
        for p in coords_raw:
            # GeoJSON coords are [lon, lat] (optionally with elevation
            # as a third member — ignored for raster).
            if isinstance(p, (list, tuple)) and len(p) >= 2:
                pts.append((float(p[0]), float(p[1])))
        return cls(
            coords=tuple(pts),
            user_count=int(edge.get("user_count", 0) or 0),
            sport=str(edge.get("sport", "all") or "all"),
        )


def _project_edge_to_tile(
    edge: HeatEdge, tile_x: int, tile_y: int, zoom: int,
) -> list[tuple[float, float]] | None:
    """Project an edge's lon/lat polyline into one tile's pixel space.

    Returns ``None`` if the edge has < 2 points (nothing to draw).
    The list may include pixels outside [0, TILE_PX) — Pillow clips at
    draw time. Caller still benefits from skipping edges whose
    bounding box is entirely outside the tile rectangle.
    """
    if len(edge.coords) < 2:
        return None
    origin_x = tile_x * TILE_PX
    origin_y = tile_y * TILE_PX
    out: list[tuple[float, float]] = []
    for lon, lat in edge.coords:
        px, py = _lonlat_to_world_px(lon, lat, zoom)
        out.append((px - origin_x, py - origin_y))
    return out


def _edge_bbox_intersects_tile(
    edge_xy: Iterable[tuple[float, float]],
    tile_min_x: float = 0.0, tile_min_y: float = 0.0,
    tile_max_x: float = float(TILE_PX), tile_max_y: float = float(TILE_PX),
) -> bool:
    """Coarse AABB rejection — avoids ImageDraw calls for far-away edges."""
    minx = float("inf")
    miny = float("inf")
    maxx = float("-inf")
    maxy = float("-inf")
    for x, y in edge_xy:
        if x < minx:
            minx = x
        if y < miny:
            miny = y
        if x > maxx:
            maxx = x
        if y > maxy:
            maxy = y
    if maxx < tile_min_x or minx > tile_max_x:
        return False
    return not (maxy < tile_min_y or miny > tile_max_y)


def render_tile_png(
    edges: Iterable[HeatEdge], tile_x: int, tile_y: int, zoom: int,
) -> bytes | None:
    """Render a single ``(z, x, y)`` tile as PNG bytes.

    Returns ``None`` if no edge falls inside the tile — empty tiles
    are skipped at write time.

    Thin anti-aliased lines in the site's hue on a transparent background;
    colour, opacity and width follow each edge's popularity score. Rare lines
    are drawn first, so a frequent corridor paints on top of quiet ones.
    """
    scored: list[tuple[float, list[tuple[float, float]]]] = []
    for edge in edges:
        if edge.user_count < 1:
            continue
        projected = _project_edge_to_tile(edge, tile_x, tile_y, zoom)
        if projected is None:
            continue
        if not _edge_bbox_intersects_tile(projected):
            continue
        scored.append((edge.score, projected))
    return draw_lines_png(scored, zoom)


def draw_lines_png(
    lines: list[tuple[float, list[tuple[float, float]]]], zoom: int,
) -> bytes | None:
    """PNG tile of ``[(heat_score, [(x, y), …] in tile px), …]`` in the site's
    look for that ``zoom`` — ``None`` when there is nothing to draw. Shared by
    the build's pyramid and the on-demand tiles above its top zoom
    (``app/api/calque_tiles.py``), so both look the same."""
    if not lines:
        return None
    ss = _SUPERSAMPLE
    size = TILE_PX * ss
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for score, pts in sorted(lines, key=lambda t: t[0]):
        if len(pts) < 2:
            continue
        width = max(_MIN_WIDTH_PX, line_width_px(zoom, score))
        r, g, b, a = line_rgba(score)
        draw.line(
            [(x * ss, y * ss) for x, y in pts],
            fill=(r, g, b, round(a * _OVERLAY_OPACITY)),
            width=max(1, round(width * ss)), joint="curve",
        )

    # Downscale with premultiplied alpha ("RGBa"): a plain RGBA resize would
    # blend the line colour with the transparent pixels' black → dark fringes.
    img = img.convert("RGBa").resize((TILE_PX, TILE_PX), Image.Resampling.LANCZOS).convert("RGBA")
    # A tile is one hue at a few opacities: a 64-colour palette (alpha kept) is
    # indistinguishable from true colour, 3x smaller (~1.5 KB) and 6x faster to
    # encode than an "optimised" RGBA PNG — measured on 600 real z14 tiles.
    img = img.quantize(_PALETTE_COLOURS, method=Image.Quantize.FASTOCTREE,
                       dither=Image.Dither.NONE)
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=6)
    return buf.getvalue()


# ── MBTiles container ────────────────────────────────────────────────────────


_MBTILES_SCHEMA = """
CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tiles (
    zoom_level INTEGER,
    tile_column INTEGER,
    tile_row INTEGER,
    tile_data BLOB,
    PRIMARY KEY (zoom_level, tile_column, tile_row)
);
"""


def init_mbtiles(
    path: str,
    *,
    bounds: tuple[float, float, float, float],
    min_zoom: int,
    max_zoom: int,
    name: str,
    description: str,
    attribution: str,
    extra_metadata: dict[str, str] | None = None,
) -> None:
    """Create the SQLite container + write the spec-required metadata.

    Spec ref: https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md

    Required metadata rows for a raster tileset: ``name``, ``format``
    (``png``), ``bounds``, ``minzoom``, ``maxzoom``. Recommended:
    ``description``, ``attribution``, ``type`` (``overlay`` since we
    don't carry a basemap underneath).
    """
    with sqlite3.connect(path) as con:
        con.executescript(_MBTILES_SCHEMA)
        meta: dict[str, str] = {
            "name": name,
            "format": "png",
            "type": "overlay",
            "version": "1.0",
            "description": description,
            "attribution": attribution,
            "bounds": ",".join(f"{v:.6f}" for v in bounds),
            "minzoom": str(min_zoom),
            "maxzoom": str(max_zoom),
            "generated_at": datetime.now(tz=UTC).isoformat(),
        }
        if extra_metadata:
            meta.update(extra_metadata)
        for k, v in meta.items():
            con.execute(
                "INSERT OR REPLACE INTO metadata(name, value) VALUES (?, ?)",
                (k, v),
            )
        con.commit()


def write_tile(con: sqlite3.Connection, zoom: int, x: int, y: int, png: bytes) -> None:
    """Insert one PNG tile into the MBTiles container.

    Y axis is XYZ-input, TMS-stored (the spec mandates TMS).
    """
    row = xyz_to_tms_row(y, zoom)
    con.execute(
        "INSERT OR REPLACE INTO tiles(zoom_level, tile_column, tile_row, tile_data) "
        "VALUES (?, ?, ?, ?)",
        (zoom, x, row, png),
    )


# ── End-to-end build ─────────────────────────────────────────────────────────


@dataclass
class RasterBuildResult:
    """Returned by :func:`build_raster_mbtiles` for telemetry + tests."""
    feature_count: int
    tile_count: int
    elapsed_s: float


def build_raster_mbtiles(
    edges: Iterable[dict],
    bbox: tuple[float, float, float, float],
    output_path: str,
    *,
    min_zoom: int = DEFAULT_ZOOM_MIN,
    max_zoom: int = DEFAULT_ZOOM_MAX,
    name: str = "CHEMINS COMMUNS — community trail heatmap (raster)",
    description: str = "Raster MBTiles export of the ODbL community cycling heatmap.",
    attribution: str = "(c) CHEMINS COMMUNS contributors -- ODbL 1.0",
    extra_metadata: dict[str, str] | None = None,
    budget_s: float | None = None,
) -> RasterBuildResult:
    """Render heat-edge polylines as a raster MBTiles file at ``output_path``.

    ``edges`` is an iterable of feature dicts shaped like the raw-trace export
    rows (LineString geometry + user_count + sport). Tiles are rendered
    only for the bbox + zoom range; empty tiles are dropped.

    If ``budget_s`` is set and the wall-clock exceeds it mid-render,
    the function raises ``TimeoutError`` — caller maps to 400 with a
    "reduce bbox" hint. Same UX as the vector MBTiles path.
    """
    start = time.monotonic()
    materialised: list[HeatEdge] = [HeatEdge.from_edge_dict(e) for e in edges]
    materialised = [e for e in materialised if len(e.coords) >= 2]

    init_mbtiles(
        output_path,
        bounds=bbox,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
        name=name,
        description=description,
        attribution=attribution,
        extra_metadata=extra_metadata,
    )

    tile_count = 0
    min_lon, min_lat, max_lon, max_lat = bbox

    # Open a single connection for the whole render pass — much faster
    # than per-tile reconnects (each connect re-opens the WAL files).
    with sqlite3.connect(output_path) as con:
        for zoom in range(min_zoom, max_zoom + 1):
            x_min, y_min, x_max, y_max = _tile_range_for_bbox(
                min_lon, min_lat, max_lon, max_lat, zoom,
            )
            for x in range(x_min, x_max + 1):
                for y in range(y_min, y_max + 1):
                    if budget_s is not None and time.monotonic() - start > budget_s:
                        log.warning(
                            "raster MBTiles build exceeded %.0fs budget at z%d (%d tiles)",
                            budget_s, zoom, tile_count,
                        )
                        raise TimeoutError(
                            f"raster build exceeded {budget_s:.0f}s budget"
                        )
                    png = render_tile_png(materialised, x, y, zoom)
                    if png is None:
                        continue
                    write_tile(con, zoom, x, y, png)
                    tile_count += 1
        con.commit()

    elapsed = time.monotonic() - start
    log.info(
        "raster MBTiles build: %d tiles, %d edges, %.2fs (z%d..z%d, bbox=%s)",
        tile_count, len(materialised), elapsed, min_zoom, max_zoom, bbox,
    )
    return RasterBuildResult(
        feature_count=len(materialised),
        tile_count=tile_count,
        elapsed_s=elapsed,
    )
