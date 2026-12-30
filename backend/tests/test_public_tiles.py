"""Public heatmap files relayed first-party by the web service.

``/tiles/<object>`` (and the whole ``TILES_HOST``) serves objects of the public
heatmap bucket: the object's own headers, single byte ranges for PMTiles, full
files streamed in chunks from one pinned generation, CORS ``*``, outside the
app's GZip. Big bodies (full downloads) are redirected to the bucket. It
replaced the paid tiles load balancer.
"""

import asyncio
from datetime import UTC, datetime

import pytest

from app.api import public_tiles as pt

POINTER = b'{"latest_url": "https://chemins-communs.fr/tiles/heatmap-display-v1.pmtiles"}' * 20
PMTILES = bytes(range(256)) * 40  # 10 240 bytes


class Gone(Exception):
    """What GCS answers for a generation that no longer exists."""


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
        if name not in self.objects or self.objects[name][3] != generation:
            raise Gone(name)  # every chunk must come from the announced generation
        data = self.objects[name][0]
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
    # Same origin as the app: a bucket object can never run as a page.
    assert r.headers["content-security-policy"] == "default-src 'none'; sandbox"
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


def test_trace_network_is_read_by_ranges(client, store):
    """What the itineraries read: a few tiles of the file ``build_pmtiles`` published
    (these are the headers it sets), from any site."""
    name = "trace-network-v496000-0123abcd.bin"
    data = b"CTRN" + bytes(range(250)) * 8
    store.objects[name] = (data, "application/octet-stream", "public, max-age=31536000, immutable", 4)
    r = client.get(f"/tiles/{name}", headers={"range": "bytes=0-99", "origin": "https://other.example"})
    assert r.status_code == 206 and r.content == data[:100]
    assert r.headers["content-range"] == f"bytes 0-99/{len(data)}"
    assert r.headers["content-type"] == "application/octet-stream"
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert r.headers["access-control-allow-origin"] == "*"
    assert "content-encoding" not in r.headers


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
    "/tiles/missing.json", "/tiles/", "/tiles", "/tiles/../etc/hosts",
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
    assert export._raster_tilejson_url() == "https://chemins-communs.fr/tiles/raster-bike/tiles.json"
    assert export._raster_tile_template_url("mtb") == "https://chemins-communs.fr/tiles/raster-mtb/{z}/{x}/{y}.png"


def test_big_bodies_are_redirected_to_the_bucket(client, store, monkeypatch):
    """Cloud Run caps an HTTP/1 response at 32 MiB and the web instance has a
    few request slots: a full 200 MB download goes straight to the bucket."""
    monkeypatch.setattr(pt, "MAX_RELAY_BYTES", 8192)
    for method in (client.get, client.head):
        r = method("/tiles/heatmap-display-v1.pmtiles", follow_redirects=False)
        assert r.status_code == 302
        assert r.headers["location"] == "https://storage.googleapis.com/bucket-test/heatmap-display-v1.pmtiles"
        assert r.headers["cache-control"] == "no-store"
    # The map's byte ranges stay first-party.
    r = client.get("/tiles/heatmap-display-v1.pmtiles", headers={"range": "bytes=0-4095"})
    assert r.status_code == 206 and r.content == PMTILES[:4096]
    assert store.reads == [("heatmap-display-v1.pmtiles", 0, 4095)]


def test_if_range_with_another_etag_sends_the_whole_file(client, store):
    """A download resumed across a rebuild must not splice two builds."""
    path = "/tiles/heatmap-display-v1.pmtiles"
    same = client.get(path, headers={"range": "bytes=10-19", "if-range": '"e9"'})
    assert same.status_code == 206 and same.content == PMTILES[10:20]
    other = client.get(path, headers={"range": "bytes=10-19", "if-range": '"old-build"'})
    assert other.status_code == 200 and other.content == PMTILES


def test_object_replaced_after_its_metadata_was_cached(client, store):
    """A rebuild rewrites the pointer while its metadata sits in the cache:
    the request is served from the new object, never a truncated body."""
    assert client.get("/tiles/heatmap-display.json").content == POINTER
    new = b'{"latest_url": "https://chemins-communs.fr/tiles/heatmap-display-v2.pmtiles"}'
    store.objects["heatmap-display.json"] = (new, "application/json", "no-store", 8)
    r = client.get("/tiles/heatmap-display.json")
    assert r.status_code == 200 and r.content == new
    assert r.headers["etag"] == '"e8"' and int(r.headers["content-length"]) == len(new)


def test_object_deleted_after_its_metadata_was_cached(client, store):
    assert client.get("/tiles/raster-road/12/2081/1494.png").status_code == 200
    del store.objects["raster-road/12/2081/1494.png"]
    assert client.get("/tiles/raster-road/12/2081/1494.png").status_code == 404


def test_read_error_before_any_byte_is_a_clean_502(client, store, monkeypatch):
    def boom(*_a):
        raise RuntimeError("gcs down")

    monkeypatch.setattr(store, "read", boom)
    r = client.get("/tiles/heatmap-display.json")
    assert r.status_code == 502 and r.content == b"Bad gateway"


@pytest.mark.parametrize("name", ["../etc/passwd", "raster-road/../x", "a//b", "", ".hidden", "x/.."])
def test_traversal_names_are_rejected(name):
    """httpx normalises ``..`` away before sending: check the raw names."""
    assert not pt.valid_object_name(name)


def _call(app, path, *, receive=None, headers=()):
    """Drive the middleware with a raw ASGI scope (no client-side normalisation)."""
    sent: list[dict] = []
    scope = {"type": "http", "method": "GET", "path": path, "scheme": "http",
             "headers": [(b"host", b"app.example"), *headers]}

    async def default_receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    asyncio.run(app(scope, receive or default_receive, send))
    return sent


def test_raw_traversal_path_is_404_without_reading(store):
    async def inner(scope, receive, send):  # pragma: no cover — must not be reached
        raise AssertionError("passed through to the app")

    sent = _call(pt.PublicTilesMiddleware(inner), "/tiles/../etc/passwd")
    assert sent[0]["status"] == 404 and store.reads == []


def test_client_disconnect_stops_the_reads(store, monkeypatch):
    """uvicorn's send() returns silently once the client is gone: the relay
    must notice the disconnect itself and stop reading the bucket."""
    monkeypatch.setattr(pt, "CHUNK_BYTES", 1024)
    big = bytes(100 * 1024)
    store.objects["big.geojsonl.gz"] = (big, "application/gzip", "public, max-age=3600", 5)
    first_body_sent = asyncio.Event()
    request_given = False
    gone = False
    sent: list[dict] = []

    async def receive():
        nonlocal request_given
        if not request_given:
            request_given = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await first_body_sent.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        nonlocal gone
        if gone:
            return  # like uvicorn after a disconnect
        sent.append(message)
        if message["type"] == "http.response.body":
            gone = True
            first_body_sent.set()

    async def inner(scope, receive_, send_):  # pragma: no cover
        raise AssertionError("passed through to the app")

    scope = {"type": "http", "method": "GET", "path": "/tiles/big.geojsonl.gz", "scheme": "http",
             "headers": [(b"host", b"app.example")]}
    asyncio.run(pt.PublicTilesMiddleware(inner)(scope, receive, send))
    assert sent[0]["status"] == 200
    assert len(store.reads) < 10, f"kept reading after the client left: {len(store.reads)} reads"


def test_gcs_adapter_is_anonymous_and_reads_the_exact_generation(monkeypatch):
    from google.cloud import storage

    calls: dict = {}

    class FakeBlob:
        size, content_type, cache_control, etag = 42, "image/png", None, "CNTx4ZCJ"
        generation, updated, content_encoding = 1796467011909844, None, None

        def __init__(self, name=None, generation=None):
            calls["blob"] = (name, generation)

        def download_as_bytes(self, **kw):
            calls["download"] = kw
            return b"x"

    class FakeBucket:
        def get_blob(self, name):
            return FakeBlob()

        def blob(self, name, generation=None):
            return FakeBlob(name, generation)

    class FakeClient:
        def bucket(self, name):
            calls["bucket"] = name
            return FakeBucket()

    monkeypatch.setattr(storage.Client, "create_anonymous_client", staticmethod(lambda: FakeClient()))
    gcs = pt.GcsTiles("common-trails-heatmap-prod")
    meta = gcs.meta("raster-road/1/1/1.png")
    assert calls["bucket"] == "common-trails-heatmap-prod"
    assert meta.etag == '"CNTx4ZCJ"' and meta.cache_control == "public, max-age=300"
    assert gcs.read("raster-road/1/1/1.png", 0, 9, meta.generation) == b"x"
    assert calls["blob"] == ("raster-road/1/1/1.png", 1796467011909844)
    # Inclusive end, stored bytes as-is (no decompressive transcoding).
    assert calls["download"] == {"start": 0, "end": 9, "raw_download": True}
