"""The calques the rebuild publishes: ``bike`` + one per sport, up to z14.

Pins, on the real ``_build_and_upload_raster_pyramid`` against an in-memory
bucket (DB-free):

* a ``raster-bike/`` calque holding every cycling sport and no running;
* every calque rendered to z14 (was capped at z12: at z14-16 a route planner
  stretched the last tile 4-16x) with a ``tiles.json`` saying so;
* a tile whose bytes are already in the bucket is not uploaded again, a changed
  one is, and a tile no trace covers any more is purged;
* threaded rasterising yields the same tiles, in the same order, as serial.
"""
import json

import pytest

import app.jobs.build_pmtiles as bp
from app.services import heatmap_raster_pyramid as pyr


def _line(coords, sport, pass_count=1):
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": coords},
        "properties": {"sport": sport, "user_count": 1, "pass_count": pass_count},
    }


# Four sports, four places ~10 km apart (no z14 tile shared).
_ROAD = [[3.800, 43.600], [3.803, 43.602]]
_GRAVEL = [[3.900, 43.600], [3.903, 43.602]]
_OFFROAD = [[4.000, 43.600], [4.003, 43.602]]
_RUNNING = [[4.100, 43.600], [4.103, 43.602]]


def _write(tmp_path, features):
    gj = tmp_path / "hm.geojsonl"
    gj.write_text("\n".join(json.dumps(f) for f in features) + "\n", encoding="utf-8")
    return str(gj)


def _corpus(tmp_path, *, with_gravel=True):
    features = [_line(_ROAD, "road", 9), _line(_OFFROAD, "offroad"), _line(_RUNNING, "running")]
    if with_gravel:
        features.append(_line(_GRAVEL, "gravel", 4))
    return _write(tmp_path, features)


class _Blob:
    def __init__(self, bucket, name):
        self._bucket, self.name, self.cache_control = bucket, name, None

    @property
    def md5_hash(self):
        return bp._png_md5_b64(self._bucket.objects[self.name])

    def upload_from_string(self, data, content_type=None):
        body = data if isinstance(data, bytes) else data.encode("utf-8")
        with self._bucket.lock:
            self._bucket.objects[self.name] = body
            self._bucket.uploads.append(self.name)

    def delete(self):
        with self._bucket.lock:
            del self._bucket.objects[self.name]
            self._bucket.deleted.append(self.name)


class _Bucket:
    def __init__(self):
        import threading

        self.objects: dict[str, bytes] = {}
        self.uploads: list[str] = []
        self.deleted: list[str] = []
        self.lock = threading.Lock()

    def blob(self, name):
        return _Blob(self, name)

    def list_blobs(self, prefix=""):
        return [_Blob(self, n) for n in sorted(self.objects) if n.startswith(prefix)]


@pytest.fixture
def bucket(monkeypatch):
    storage = pytest.importorskip("google.cloud.storage")
    fake = _Bucket()

    class _Client:
        def bucket(self, _name):
            return fake

    monkeypatch.setattr(storage, "Client", _Client)
    monkeypatch.setenv("HEATMAP_RASTER_PYRAMID", "true")
    monkeypatch.setenv("HEATMAP_GCS_BUCKET", "test-bucket")
    monkeypatch.setenv("HEATMAP_PUBLIC_BASE_URL", "https://example.test/tiles")
    for var in ("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", "HEATMAP_RASTER_MAX_ZOOM",
                "HEATMAP_RASTER_MIN_ZOOM", "HEATMAP_RASTER_COMBINED",
                "HEATMAP_RASTER_PER_SPORT"):
        monkeypatch.delenv(var, raising=False)
    return fake


def _tile_at(prefix, lon, lat, zoom):
    px, py = pyr._lonlat_to_world_px(lon, lat, zoom)
    return f"{prefix}/{zoom}/{int(px // pyr.TILE_PX)}/{int(py // pyr.TILE_PX)}.png"


def test_bike_calque_is_every_cycling_sport_and_never_running():
    assert bp.calque_sport_filter("bike") == {"road", "gravel", "mtb", "offroad"}
    assert bp.calque_sport_filter("offroad") == {"gravel", "mtb", "offroad"}
    assert bp.calque_sport_filter("road") == {"road"}
    assert bp.calque_sport_filter("running") == {"running"}
    assert bp.DEFAULT_CALQUE_SPORT == "bike"
    assert bp._CALQUE_SPORTS[0] == "bike"  # rendered first: the promoted one


def test_calque_max_zoom_default_and_env(monkeypatch):
    monkeypatch.delenv("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", raising=False)
    assert bp.calque_max_zoom() == 14
    monkeypatch.setenv("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", "13")
    assert bp.calque_max_zoom() == 13
    monkeypatch.setenv("HEATMAP_RASTER_PER_SPORT_MAX_ZOOM", "nope")
    assert bp.calque_max_zoom() == 14


def test_build_publishes_bike_and_per_sport_calques_up_to_z14(bucket, tmp_path):
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))

    # Every calque has z13 and z14 tiles and a tiles.json that says maxzoom 14.
    for calque in ("bike", "road", "gravel", "running", "offroad"):
        prefix = f"raster-{calque}"
        zooms = {int(n.split("/")[1]) for n in bucket.objects
                 if n.startswith(prefix + "/") and n.endswith(".png")}
        assert zooms == set(range(6, 15)), (calque, zooms)
        tj = json.loads(bucket.objects[f"{prefix}/tiles.json"])
        assert (tj["minzoom"], tj["maxzoom"]) == (6, 14)
        assert tj["tiles"] == [f"https://example.test/tiles/{prefix}/{{z}}/{{x}}/{{y}}.png"]
    # No trace → no calque (mtb has no feature here), and no all-sports pyramid.
    assert not any(n.startswith(("raster-mtb/", "raster/")) for n in bucket.objects)

    # bike = road + gravel + offroad traces, and NOT the running one.
    for coords in (_ROAD, _GRAVEL, _OFFROAD):
        assert _tile_at("raster-bike", *coords[0], 14) in bucket.objects
    assert _tile_at("raster-bike", *_RUNNING[0], 14) not in bucket.objects
    assert _tile_at("raster-running", *_RUNNING[0], 14) in bucket.objects
    # A bike tile is the same picture as the per-sport tile it comes from.
    assert (bucket.objects[_tile_at("raster-bike", *_ROAD[0], 14)]
            == bucket.objects[_tile_at("raster-road", *_ROAD[0], 14)])


def test_rebuild_skips_unchanged_tiles_and_purges_stale_ones(bucket, tmp_path):
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))
    first = dict(bucket.objects)
    gravel_bike_tile = _tile_at("raster-bike", *_GRAVEL[0], 14)
    assert gravel_bike_tile in first

    # Same corpus again: not one PNG is re-uploaded, nothing is deleted.
    bucket.uploads.clear()
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))
    assert [n for n in bucket.uploads if n.endswith(".png")] == []
    assert bucket.deleted == []
    assert bucket.objects == first

    # The gravel trace is gone (deleted ride): its tiles leave the bike calque,
    # the tiles of the remaining traces are neither re-uploaded nor deleted.
    bucket.uploads.clear()
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path, with_gravel=False))
    assert gravel_bike_tile in bucket.deleted
    assert gravel_bike_tile not in bucket.objects
    road_tile = _tile_at("raster-bike", *_ROAD[0], 14)
    assert road_tile in bucket.objects and road_tile not in bucket.uploads

    # A tile whose content changed IS uploaded again.
    bucket.uploads.clear()
    changed = _write(tmp_path, [_line(_ROAD, "road", 60), _line(_OFFROAD, "offroad"),
                                _line(_RUNNING, "running")])
    bp._build_and_upload_raster_pyramid(changed)
    assert road_tile in bucket.uploads
    assert bucket.objects[road_tile] != first[road_tile]


def test_purge_removes_a_tile_another_build_uploaded_meanwhile(bucket, tmp_path, monkeypatch):
    """Builds can overlap. A tile an OLDER build uploads while this one renders
    (a ride deleted in between) is not in this build's first listing: the purge
    must list again, or that tile stays public until the next build."""
    late = "raster-bike/14/1/1.png"
    real = bp._render_and_upload_pyramid

    def _render_then_race(parsed, **kwargs):
        out = real(parsed, **kwargs)
        if kwargs["prefix"] == "raster-bike":
            bucket.objects[late] = b"tile of a deleted ride"
        return out

    monkeypatch.setattr(bp, "_render_and_upload_pyramid", _render_then_race)
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))
    assert late in bucket.deleted and late not in bucket.objects


def test_tile_with_no_known_md5_is_uploaded(bucket, tmp_path, monkeypatch):
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))
    monkeypatch.setattr(_Blob, "md5_hash", None)
    bucket.uploads.clear()
    bp._build_and_upload_raster_pyramid(_corpus(tmp_path))
    assert _tile_at("raster-bike", *_ROAD[0], 14) in bucket.uploads


def test_md5_matches_the_form_gcs_reports():
    # GCS ``md5Hash`` = base64 of the raw MD5 digest (documented example).
    assert bp._png_md5_b64(b"hello world") == "XrY7u+Ae7tCTyyK7j1rNww=="


def test_threaded_render_matches_serial(tmp_path):
    parsed = pyr.parse_heat_edges(_corpus(tmp_path))

    def _render(workers):
        calls: list[tuple[int, int, int, bytes]] = []
        stats = pyr.render_pyramid_from_parsed(
            parsed, upload_png=lambda z, x, y, b: calls.append((z, x, y, b)),
            min_zoom=6, max_zoom=14, render_workers=workers,
        )
        return stats, calls

    serial_stats, serial_calls = _render(1)
    threaded_stats, threaded_calls = _render(4)
    assert serial_stats["by_zoom"][14] >= 4
    assert threaded_stats == serial_stats
    assert threaded_calls == serial_calls  # same tiles, same bytes, same order


def test_render_workers_env_default_and_override(monkeypatch):
    monkeypatch.delenv("HEATMAP_RASTER_RENDER_WORKERS", raising=False)
    assert bp._raster_render_workers() == 2
    monkeypatch.setenv("HEATMAP_RASTER_RENDER_WORKERS", "1")
    assert bp._raster_render_workers() == 1
    monkeypatch.setenv("HEATMAP_RASTER_RENDER_WORKERS", "x")
    assert bp._raster_render_workers() == 2
    monkeypatch.setenv("HEATMAP_RASTER_RENDER_WORKERS", "0")
    assert bp._raster_render_workers() == 1
