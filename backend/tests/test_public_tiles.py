"""Public heatmap files relayed first-party by the web service.

``/tiles/<object>`` (and the whole ``TILES_HOST``) serves objects of the public
heatmap bucket: the object's own headers, single byte ranges for PMTiles, full
files streamed in chunks from one pinned generation, CORS ``*``, outside the
app's GZip. It replaced the paid tiles load balancer.
"""

from datetime import UTC, datetime

import pytest

from app.api import public_tiles as pt

POINTER = b'{"latest_url": "https://chemins-communs.fr/tiles/heatmap-display-v1.pmtiles"}' * 20
PMTILES = bytes(range(256)) * 40  # 10 240 bytes


class FakeStore:
    def __init__(self):
        self.objects = {
            "heatmap-display.json": (POINTER, "application/json", "no-store", 7),
            "heatmap-display-v1.pmtiles": (PMTILES, "application/vnd.pmtiles", "public, max-age=31536000, immutable", 9),
            "raster-road/12/2081/1494.png": (b"\x89PNG fake", "image/png", "public, max-age=3600", 3),
        }
        self.reads: list[tuple] = []

    def meta(self, name):
        o = self.objects.get(name)
        if o is None:
            return None
        data, ctype, cc, gen = o
        return pt.ObjectMeta(
            size=len(data), content_type=ctype, cache_control=cc, etag=f'"e{gen}"',
            generation=gen, updated=datetime(2026, 12, 1, 8, 0, tzinfo=UTC), content_encoding=None,
        )

    def read(self, name, start, end, generation):
        data, _ct, _cc, gen = self.objects[name]
        assert generation == gen, "every chunk must come from the announced generation"
        self.reads.append((name, start, end))
        return data[start:end + 1]


@pytest.fixture
def store(monkeypatch):
    fake = FakeStore()
    monkeypatch.setenv("HEATMAP_GCS_BUCKET", "bucket-test")
    monkeypatch.setenv("TILES_HOST", "tiles.example")
    monkeypatch.setattr(pt, "get_store", lambda _bucket: fake)
    pt._meta_cache.clear()
    yield fake
    pt._meta_cache.clear()


def test_full_file_with_the_objects_own_headers(client, store):
    r = client.get("/tiles/heatmap-display.json", headers={"accept-encoding": "gzip"})
    assert r.status_code == 200
    assert r.content == POINTER
    assert r.headers["content-type"] == "application/json"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["etag"] == '"e7"'
    assert r.headers["accept-ranges"] == "bytes"
    assert r.headers["access-control-allow-origin"] == "*"
    assert r.headers["x-content-type-options"] == "nosniff"
    # Outside the app's GZip: the bytes are relayed as stored.
    assert "content-encoding" not in r.headers
    assert int(r.headers["content-length"]) == len(POINTER)


@pytest.mark.parametrize("rng,start,end", [
    ("bytes=10-19", 10, 19),
    ("bytes=10240-", None, None),  # past the end: handled below
    ("bytes=-5", 10235, 10239),
    ("bytes=10000-", 10000, 10239),
    ("bytes=10000-99999", 10000, 10239),
])
def test_single_byte_range(client, store, rng, start, end):
    r = client.get("/tiles/heatmap-display-v1.pmtiles", headers={"range": rng})
    if start is None:
        assert r.status_code == 416
        assert r.headers["content-range"] == f"bytes */{len(PMTILES)}"
        return
    assert r.status_code == 206
    assert r.headers["content-range"] == f"bytes {start}-{end}/{len(PMTILES)}"
    assert r.content == PMTILES[start:end + 1]
    assert int(r.headers["content-length"]) == end - start + 1


def test_unsupported_range_serves_the_whole_file(client, store):
    r = client.get("/tiles/heatmap-display-v1.pmtiles", headers={"range": "bytes=0-1,5-6"})
    assert r.status_code == 200 and r.content == PMTILES


def test_full_file_is_streamed_in_chunks_from_one_generation(client, store, monkeypatch):
    monkeypatch.setattr(pt, "CHUNK_BYTES", 4096)
    r = client.get("/tiles/heatmap-display-v1.pmtiles")
    assert r.status_code == 200 and r.content == PMTILES
    assert [(s, e) for _n, s, e in store.reads] == [(0, 4095), (4096, 8191), (8192, 10239)]


def test_head_reads_no_bytes(client, store):
    r = client.head("/tiles/heatmap-display-v1.pmtiles")
    assert r.status_code == 200 and r.content == b""
    assert int(r.headers["content-length"]) == len(PMTILES)
    assert store.reads == []


def test_if_none_match_answers_304_without_reading(client, store):
    r = client.get("/tiles/raster-road/12/2081/1494.png", headers={"if-none-match": '"e3"'})
    assert r.status_code == 304 and store.reads == []


@pytest.mark.parametrize("path", [
    "/tiles/missing.json", "/tiles/", "/tiles", "/tiles/../etc/passwd",
    "/tiles/a//b", "/tiles/.hidden", "/tiles/raster-road/../x",
])
def test_missing_or_invalid_objects_are_404(client, store, path):
    assert client.get(path).status_code == 404
    assert store.reads == []


def test_only_read_methods(client, store):
    assert client.post("/tiles/heatmap-display.json").status_code == 405
    r = client.options("/tiles/heatmap-display.json")
    assert r.status_code == 204
    assert "Range" in r.headers["access-control-allow-headers"]
    assert r.headers["access-control-allow-origin"] == "*"


def test_legacy_tiles_host_serves_the_bucket_at_its_root(client, store):
    r = client.get("/raster-road/12/2081/1494.png", headers={"host": "tiles.example"})
    assert r.status_code == 200 and r.content == b"\x89PNG fake"
    assert r.headers["content-type"] == "image/png"
    # The app's own routes on its own host are untouched.
    assert client.get("/healthz").status_code == 200


def test_hsts_on_https(client, store):
    r = client.get("/tiles/heatmap-display.json", headers={"x-forwarded-proto": "https"})
    assert r.headers["strict-transport-security"] == "max-age=31536000"
    assert "strict-transport-security" not in client.get("/tiles/heatmap-display.json").headers


def test_unconfigured_bucket_is_404_and_the_app_still_answers(client, monkeypatch):
    monkeypatch.delenv("HEATMAP_GCS_BUCKET", raising=False)
    monkeypatch.delenv("TILES_HOST", raising=False)
    assert client.get("/tiles/heatmap-display.json").status_code == 404
    assert client.get("/healthz").status_code == 200


def test_storage_error_is_a_clean_502(client, store, monkeypatch):
    def boom(_name):
        raise RuntimeError("gcs down")

    monkeypatch.setattr(store, "meta", boom)
    assert client.get("/tiles/heatmap-display.json").status_code == 502


def test_exports_point_at_the_first_party_base(monkeypatch):
    from app.api import export

    monkeypatch.setenv("HEATMAP_GCS_BUCKET", "common-trails-heatmap-prod")
    monkeypatch.setenv("HEATMAP_PUBLIC_BASE_URL", "https://chemins-communs.fr/tiles")
    assert export._canonical_pmtiles_url() == "https://chemins-communs.fr/tiles/heatmap-display.pmtiles"
    assert export._canonical_geojsonl_url().startswith("https://chemins-communs.fr/tiles/")
    assert export._raster_tilejson_url() == "https://chemins-communs.fr/tiles/raster/tiles.json"
    assert export._raster_tile_template_url() == "https://chemins-communs.fr/tiles/raster/{z}/{x}/{y}.png"
