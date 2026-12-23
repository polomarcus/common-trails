"""The heatmap as a planner layer — the URLs computed on request
(``app/api/calque_tiles.py``, served through the public tiles relay) and the
look shared with the pre-rendered tiles.

* ``calque/<name>/style.json`` — a MapLibre style (gpx.studio draws it as
  vector): the site's ramps, the calque's sports, CORS-open;
* ``calque/vector/{z}/{x}/{y}.pbf`` — a tile read out of the published PMTiles;
* ``raster-<name>/{z}/{x}/{y}.png`` above the pyramid's top zoom — drawn from
  the deepest vector tile (VisuGPX has no "max zoom": a 404 there made the
  overlay vanish when zooming in to trace);
* the tiles look like the site: thin, one hue, pale = rare → dark = frequent
  (they were 1-5 px opaque lines in five unrelated colours).
"""
from __future__ import annotations

import gzip
import io
import json
import os
import re
import struct
from datetime import UTC, datetime
from pathlib import Path

import pytest
from PIL import Image

from app.api import calque_tiles as ct
from app.api import public_tiles as pt
from app.services import heatmap_raster as hr
from app.services import mvt_raster, pmtiles_reader

# ── a hand-made vector tile ──────────────────────────────────────────────────


def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _field(num: int, wire: int, payload: bytes) -> bytes:
    return _varint((num << 3) | wire) + (_varint(len(payload)) if wire == 2 else b"") + payload


def _zz(n: int) -> int:
    return (n << 1) ^ (n >> 63)


def _mvt(features: list[tuple[str, float, list[tuple[int, int]]]], layer: str = "trails") -> bytes:
    """One-layer MVT: ``(sport, heat_score, [(x, y), …] in 0..4096)`` lines."""
    keys = ["sport", "heat_score"]
    values: list[bytes] = []
    feats = b""
    for sport, score, pts in features:
        values.append(_field(1, 2, sport.encode()))
        values.append(_field(3, 1, struct.pack("<d", score)))
        tags = b"".join(_varint(v) for v in (0, len(values) - 2, 1, len(values) - 1))
        cmds = [(1 << 3) | 1, _zz(pts[0][0]), _zz(pts[0][1]), ((len(pts) - 1) << 3) | 2]
        px, py = pts[0]
        for x, y in pts[1:]:
            cmds += [_zz(x - px), _zz(y - py)]
            px, py = x, y
        geom = b"".join(_varint(c) for c in cmds)
        feats += _field(2, 2, _field(2, 2, tags) + _field(3, 0, _varint(2)) + _field(4, 2, geom))
    body = _field(1, 2, layer.encode()) + feats
    body += b"".join(_field(3, 2, k.encode()) for k in keys)
    body += b"".join(_field(4, 2, v) for v in values)
    body += _field(5, 0, _varint(4096))
    return _field(3, 2, body)


# A frequent road line across the tile's top half, a rare running line across
# its bottom half.
TILE = _mvt([
    ("road", 0.9, [(0, 1024), (4096, 1024)]),
    ("running", 0.2, [(0, 3072), (4096, 3072)]),
])


def _rgba(png: bytes) -> Image.Image:
    return Image.open(io.BytesIO(png)).convert("RGBA")


def test_decode_features_returns_properties_and_lines():
    extent, feats = mvt_raster.decode_features(TILE, "trails")
    assert extent == 4096
    assert [(p["sport"], p["heat_score"]) for p, _ in feats] == [("road", 0.9), ("running", 0.2)]
    assert feats[0][1] == [[(0, 1024), (4096, 1024)]]
    assert mvt_raster.decode_features(TILE, "heat_points") == (4096, [])


# ── the look ─────────────────────────────────────────────────────────────────


def _row_profile(img: Image.Image, x: int) -> list[int]:
    return [img.getpixel((x, y))[3] for y in range(img.height)]


def test_tiles_are_thin_one_hue_and_semi_transparent():
    frequent = _rgba(hr.draw_lines_png([(0.9, [(0.0, 128.0), (256.0, 128.0)])], 14))
    rare = _rgba(hr.draw_lines_png([(0.2, [(0.0, 128.0), (256.0, 128.0)])], 14))
    for img, max_px in ((frequent, 6), (rare, 3)):
        alphas = _row_profile(img, 128)
        assert 1 <= sum(1 for a in alphas if a > 20) <= max_px  # a thin line, not a band
        assert max(alphas) < 255  # never fully opaque: the road stays readable
    # One hue, pale = rare → dark = frequent (the site's ramp ends).
    r, g, b, _a = frequent.getpixel((128, 128))
    assert (r, g, b) != (0, 0, 0) and r > b > g and r < 140  # burgundy
    r2, g2, b2, _a2 = rare.getpixel((128, 128))
    assert r2 > 220 and b2 > g2 and (r2 + g2 + b2) > (r + g + b) + 200  # pale pink
    assert max(_row_profile(rare, 128)) < max(_row_profile(frequent, 128))


def test_a_frequent_line_is_drawn_over_a_rare_one():
    both = [(0.9, [(0.0, 128.0), (256.0, 128.0)]), (0.2, [(0.0, 128.0), (256.0, 128.0)])]
    alone = hr.draw_lines_png(both[:1], 14)
    assert hr.draw_lines_png(both, 14) == alone == hr.draw_lines_png(both[::-1], 14)


def test_nothing_to_draw_is_no_tile():
    assert hr.draw_lines_png([], 14) is None


def test_backend_ramps_mirror_the_site():
    """The tiles and the style copy the site's ramps: a retune of
    ``community-heatmap-layers.ts`` must reach them (or fail here)."""
    ts = None
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "frontend" / "lib" / "community-heatmap-layers.ts"
        if candidate.is_file():
            ts = candidate.read_text()
            break
    if ts is None:
        # CI mounts ./frontend/lib (docker-compose.backend.yml): a missing file
        # there means the guard silently stopped guarding — fail, don't skip.
        # The skip is only for a local run where ./backend alone is mounted.
        if os.environ.get("CI"):
            pytest.fail("frontend/lib/community-heatmap-layers.ts not mounted in CI")
        pytest.skip("frontend/lib/community-heatmap-layers.ts not mounted")

    def nums(text: str) -> tuple[float, ...]:
        return tuple(float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", text))

    block = re.search(r"HEAT_RAMP_STOPS[^=]*=\s*\[(.*?)\];", ts, re.S).group(1)
    stops = tuple((float(p), c) for p, c in re.findall(r"\[([\d.]+),\s*'(#[0-9a-fA-F]{6})'\]", block))
    assert stops == hr.HEAT_RAMP_STOPS
    by_score = re.search(r"const byScore = .*?\['get', 'heat_score'\],\s*([\d., abcd]+)\];", ts, re.S).group(1)
    assert nums(by_score) == hr.SCORE_STOPS
    opacity = re.search(r"LINE_OPACITY_RAMP: Expr = byScore\(([^)]*)\)", ts).group(1)
    assert nums(opacity) == hr.LINE_OPACITY_STOPS
    width = re.search(r"LINE_WIDTH_RAMP: Expr = \[(.*?)\];", ts, re.S).group(1)
    assert f"['exponential', {hr.LINE_WIDTH_ZOOM_BASE}]" in width
    rows = tuple((int(z), nums(v)) for z, v in re.findall(r"(\d+),\s*byScore\(([^)]*)\)", width))
    assert rows == hr.LINE_WIDTH_STOPS


def test_line_width_follows_the_sites_zoom_ramp():
    assert hr.line_width_px(8, 0.2) == pytest.approx(0.4)
    assert hr.line_width_px(13, 0.85) == pytest.approx(2.8)
    assert hr.line_width_px(16, 0.2) == pytest.approx(1.6)
    assert hr.line_width_px(13, 0.2) < hr.line_width_px(14, 0.2) < hr.line_width_px(16, 0.2)
    assert hr.line_width_px(25, 1.0) == pytest.approx(6.0) and hr.line_width_px(2, 0.0) == pytest.approx(0.4)


# ── the style ────────────────────────────────────────────────────────────────


def test_style_is_the_sites_line_layer_for_the_calques_sports():
    style = ct.build_style("bike", "https://x.test/tiles/calque/vector/{z}/{x}/{y}.pbf")
    assert style["version"] == 8
    (source,) = style["sources"].values()
    assert source["type"] == "vector" and source["tiles"] == ["https://x.test/tiles/calque/vector/{z}/{x}/{y}.pbf"]
    assert (source["minzoom"], source["maxzoom"]) == (6, 14)
    assert "ODbL" in source["attribution"]
    (layer,) = style["layers"]  # an overlay: one line layer, no background
    assert layer["type"] == "line" and layer["source-layer"] == "trails"
    assert layer["filter"] == ["in", ["get", "sport"], ["literal", ["gravel", "mtb", "offroad", "road"]]]
    assert layer["paint"]["line-color"][:3] == ["interpolate", ["linear"], ["get", "heat_score"]]
    assert layer["paint"]["line-color"][3:] == [0.2, "#f5b3cf", 0.4, "#e0619e", 0.6, "#c2185b",
                                                0.75, "#8e0f4a", 0.9, "#5c0a33"]
    assert layer["paint"]["line-width"][:3] == ["interpolate", ["exponential", 1.5], ["zoom"]]
    running = ct.build_style("running", "u")["layers"][0]["filter"]
    assert running == ["in", ["get", "sport"], ["literal", ["running"]]]


# ── through the relay ────────────────────────────────────────────────────────


class _Store:
    """The published PMTiles + one pyramid tile, as the relay's store sees them."""

    def __init__(self):
        self.objects = {
            "heatmap-display.pmtiles": (b"pmtiles bytes", 41),
            "raster-bike/14/8366/5980.png": (b"\x89PNG stored", 5),
        }

    def meta(self, name):
        o = self.objects.get(name)
        if o is None:
            return None
        return pt.ObjectMeta(
            size=len(o[0]), content_type="image/png", cache_control="public, max-age=3600",
            etag=f'"e{o[1]}"', generation=o[1], updated=datetime(2026, 12, 1, tzinfo=UTC),
            content_encoding=None,
        )

    def read(self, name, start, end, generation):
        return self.objects[name][0][start:end + 1]


@pytest.fixture
def relay(client, monkeypatch):
    store = _Store()
    monkeypatch.setenv("HEATMAP_GCS_BUCKET", "bucket-test")
    monkeypatch.setenv("HEATMAP_PUBLIC_BASE_URL", "https://chemins-communs.fr/tiles")
    monkeypatch.delenv("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", raising=False)
    monkeypatch.setattr(pt, "get_store", lambda _bucket: store)
    pt._meta_cache.clear()
    ct._decoded.clear()
    asked: list[tuple[int, int, int]] = []

    class _Header:
        max_zoom = 15
        tile_compression = 2

    def _get_tile(_key, _read, z, x, y):
        asked.append((z, x, y))
        if (z, x, y) in ((14, 8366, 5980), (15, 16732, 11960)):
            return _Header, gzip.compress(TILE)
        return _Header, None

    monkeypatch.setattr(pmtiles_reader, "get_tile", _get_tile)
    monkeypatch.setattr(pmtiles_reader, "header_and_root", lambda _k, _r: (_Header, []))
    client.asked = asked
    yield client
    pt._meta_cache.clear()
    ct._decoded.clear()


def test_style_url_is_public_cors_open_and_points_at_the_vector_tiles(relay):
    r = relay.get("/tiles/calque/bike/style.json", headers={"origin": "https://gpx.studio"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/json"
    assert r.headers["access-control-allow-origin"] == "*"
    assert "max-age" in r.headers["cache-control"]
    style = r.json()
    assert style["sources"]["chemins-communs"]["tiles"] == [
        "https://chemins-communs.fr/tiles/calque/vector/{z}/{x}/{y}.pbf"
    ]
    assert relay.get("/tiles/calque/road/style.json").json()["layers"][0]["filter"][2] == ["literal", ["road"]]
    assert relay.get("/tiles/calque/nope/style.json").status_code == 404


def test_vector_tile_is_read_out_of_the_published_pmtiles(relay):
    r = relay.get("/tiles/calque/vector/14/8366/5980.pbf")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/vnd.mapbox-vector-tile"
    assert r.headers["access-control-allow-origin"] == "*"
    assert r.content == TILE  # stored gzip'd, announced as such, decoded by the client
    assert r.headers["etag"] == '"41-14-8366-5980"'
    assert relay.get("/tiles/calque/vector/14/8366/5980.pbf",
                     headers={"if-none-match": '"41-14-8366-5980"'}).status_code == 304
    # Nothing ridden there: an empty tile, not an error.
    assert relay.get("/tiles/calque/vector/14/1/1.pbf").status_code == 204
    # Outside the grid / the zooms the source announces.
    assert relay.get("/tiles/calque/vector/14/99999/1.pbf").status_code == 404
    assert relay.get("/tiles/calque/vector/3/1/1.pbf").status_code == 404


def test_pyramid_tiles_stay_plain_bucket_objects(relay):
    r = relay.get("/tiles/raster-bike/14/8366/5980.png")
    assert r.status_code == 200 and r.content == b"\x89PNG stored"
    assert relay.get("/tiles/raster-bike/14/1/1.png").status_code == 404
    assert relay.asked == []  # no vector tile read for a pre-rendered zoom


def test_raster_above_the_pyramid_is_drawn_from_the_deepest_vector_tile(relay):
    # z16 tile (33464, 23920) = top-left quarter of z15 (16732, 11960).
    r = relay.get("/tiles/raster-bike/16/33464/23920.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.headers["access-control-allow-origin"] == "*"
    assert relay.asked == [(15, 16732, 11960)]
    img = _rgba(r.content)
    assert img.size == (256, 256)
    # The road line sits at 1/4 of the z15 tile → the middle of this quarter.
    alphas = [img.getpixel((128, y))[3] for y in range(256)]
    assert max(alphas[118:138]) > 100 and max(alphas[:100] + alphas[160:]) == 0

    # A client that already has it: 304, without reading or drawing anything.
    again = relay.get("/tiles/raster-bike/16/33464/23920.png", headers={"if-none-match": r.headers["etag"]})
    assert again.status_code == 304 and again.content == b""

    # The bottom-left quarter holds only the RUNNING line: nothing on the bike
    # calque, the line on the running one.
    bike = _rgba(relay.get("/tiles/raster-bike/16/33464/23921.png").content)
    run = _rgba(relay.get("/tiles/raster-running/16/33464/23921.png").content)
    assert bike.getextrema()[3][1] == 0
    assert run.getextrema()[3][1] > 0
    # One vector tile fed the three raster tiles.
    assert relay.asked == [(15, 16732, 11960)]


def test_raster_overzoom_bounds(relay):
    # Nothing ridden there: a transparent tile (the planner asked a zoom we serve).
    r = relay.get("/tiles/raster-bike/17/5/5.png")
    assert r.status_code == 200 and _rgba(r.content).getextrema()[3][1] == 0
    # gpx.studio's default "Max zoom" is 20: still served, from the z15 tile.
    assert relay.get("/tiles/raster-bike/20/535424/382720.png").status_code == 200
    assert relay.get("/tiles/raster-bike/21/1/1.png").status_code == 404
    assert relay.get("/tiles/raster-nope/16/1/1.png").status_code == 404
    assert relay.get("/tiles/raster-bike/16/99999999/1.png").status_code == 404


def test_unreadable_vector_tile_is_a_404_not_a_502(relay, monkeypatch):
    class _Header:
        max_zoom = 15
        tile_compression = 2

    monkeypatch.setattr(pmtiles_reader, "get_tile", lambda *_a: (_Header, b"not gzip at all"))
    assert relay.get("/tiles/raster-bike/16/33464/23920.png").status_code == 404
    for cut in (1, 4):  # truncated mid-varint, then mid-double
        monkeypatch.setattr(pmtiles_reader, "get_tile",
                            lambda *_a, cut=cut: (_Header, gzip.compress(TILE[:-cut])))
        assert relay.get("/tiles/raster-bike/16/33464/23920.png").status_code == 404


def test_only_small_non_empty_vector_tiles_are_kept_in_memory(relay, monkeypatch):
    relay.get("/tiles/raster-bike/17/5/5.png")  # empty
    assert len(ct._decoded._d) == 0
    relay.get("/tiles/raster-bike/16/33464/23920.png")
    assert len(ct._decoded._d) == 1
    ct._decoded.clear()
    monkeypatch.setattr(ct, "_CACHEABLE_STORED_BYTES", 1)  # "a big tile"
    relay.get("/tiles/raster-bike/16/33464/23920.png")
    assert len(ct._decoded._d) == 0


def test_web_and_build_agree_on_the_pyramids_top_zoom(monkeypatch):
    import app.jobs.build_pmtiles as bp

    monkeypatch.delenv("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", raising=False)
    monkeypatch.setenv("HEATMAP_RASTER_MAX_ZOOM", "12")
    assert bp.calque_max_zoom() == 12 == ct.raster_native_max_zoom()


def test_discovery_advertises_the_styles(relay):
    raster = next(f for f in relay.get("/export/heatmap").json()["formats"] if f["format"] == "raster")
    assert raster["style"] == "https://chemins-communs.fr/tiles/calque/bike/style.json"
    assert raster["styles"]["gravel"] == "https://chemins-communs.fr/tiles/calque/gravel/style.json"
    assert set(raster["styles"]) == set(raster["sports"])
    # Every advertised style is really served.
    for url in raster["styles"].values():
        assert relay.get(url.removeprefix("https://chemins-communs.fr")).status_code == 200


def test_style_base_follows_the_request_when_not_configured():
    assert ct.public_base_url("https", "tiles.example", True) == "https://tiles.example"
    assert ct.public_base_url("http", "localhost:8787", False) == "http://localhost:8787/tiles"
    assert json.dumps(ct.build_style("bike", "u"))  # serialisable
