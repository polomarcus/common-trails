"""Public heatmap files, served by the web service on first-party URLs.

Replaces the HTTPS load balancer + CDN that fronted the public heatmap bucket
on ``tiles.chemins-communs.fr``: its forwarding rule alone was about half of
the monthly bill, for a handful of requests a day. The URLs stay first-party
(ad blockers and Firefox's tracking protection block ``storage.googleapis.com``
for page sub-resources, the reason that domain existed):

* ``https://chemins-communs.fr/tiles/<object>`` — what the app, the freshness
  pointer and the "calque" links use (same origin as the app: no CORS, no DNS);
* ``https://tiles.chemins-communs.fr/<object>`` — the legacy links riders pasted
  into gpx.studio / VisuGPX, once that host is mapped to this service
  (``TILES_HOST``).

Read-only: GET / HEAD / OPTIONS on objects of the public bucket
(``HEATMAP_GCS_BUCKET``), read with an ANONYMOUS client — nothing is exposed
that ``storage.googleapis.com`` does not already serve. The object's own
Content-Type, Cache-Control and ETag are relayed; a single ``Range`` is
honoured (PMTiles reads byte ranges; ``If-Range`` respected).

Only SMALL bodies are relayed (≤ ``MAX_RELAY_BYTES``: tiles, PMTiles ranges,
the pointer, raster PNGs). A bigger body — a full PMTiles / GeoJSONL download
(120–200 MB) — answers ``302`` to the object on ``storage.googleapis.com``: a
top-level download there is not blocked, Cloud Run caps an HTTP/1 response at
32 MiB, and a long download would hold one of the web instance's few request
slots for minutes.

A relayed body is read from the generation its headers announce; the first
chunk is read BEFORE the headers go out, so an object replaced by a rebuild
(stale cached metadata → that generation is gone) is retried once with fresh
metadata instead of answering a truncated body. A client that disconnects
stops the reads.

An ASGI middleware, registered outermost: these responses bypass the app's
GZip (it would recompress PNG/gzip bytes and break byte ranges), its CORS
(the files are public: ``*``) and its API security headers (they carry their
own: nosniff, a sandboxing CSP, HSTS on HTTPS).
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from email.utils import format_datetime
from urllib.parse import quote

import anyio
from starlette.concurrency import run_in_threadpool

log = logging.getLogger(__name__)

PATH_PREFIX = "/tiles/"
CHUNK_BYTES = 4 * 1024 * 1024
MAX_RELAY_BYTES = 16 * 1024 * 1024
_META_TTL_S = 10.0
_OBJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-/]{0,300}$")
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_CORS = [
    (b"access-control-allow-origin", b"*"),
    (b"access-control-expose-headers", b"Content-Range, Content-Length, Accept-Ranges, ETag"),
]


def tiles_host() -> str:
    """Host whose whole path space is the bucket (legacy ``tiles.*``), or ''."""
    return os.environ.get("TILES_HOST", "").strip().lower()


def tiles_bucket() -> str:
    return os.environ.get("HEATMAP_GCS_BUCKET", "").strip()


def gcs_object_url(bucket: str, name: str) -> str:
    return f"https://storage.googleapis.com/{bucket}/{quote(name, safe='/')}"


@dataclass(frozen=True)
class ObjectMeta:
    size: int
    content_type: str
    cache_control: str
    etag: str
    generation: int
    updated: datetime | None
    content_encoding: str | None


class GcsTiles:
    """The storage side (a fake replaces it in tests). Anonymous on purpose:
    it can read exactly what the public can, nothing of the service account's."""

    def __init__(self, bucket_name: str, client=None):
        if client is None:
            from google.cloud import storage

            client = storage.Client.create_anonymous_client()
        self._bucket = client.bucket(bucket_name)

    def meta(self, name: str) -> ObjectMeta | None:
        blob = self._bucket.get_blob(name)
        if blob is None:
            return None
        etag = blob.etag or ""
        if etag and not etag.startswith('"'):
            etag = f'"{etag}"'
        return ObjectMeta(
            size=int(blob.size or 0),
            content_type=blob.content_type or "application/octet-stream",
            cache_control=blob.cache_control or "public, max-age=300",
            etag=etag,
            generation=int(blob.generation or 0),
            updated=blob.updated,
            content_encoding=blob.content_encoding,
        )

    def read(self, name: str, start: int, end: int, generation: int) -> bytes:
        """Bytes ``start``..``end`` (inclusive) of that exact generation,
        stored bytes as-is (no decompressive transcoding)."""
        blob = self._bucket.blob(name, generation=generation or None)
        return blob.download_as_bytes(start=start, end=end, raw_download=True)


_store_lock = threading.Lock()
_stores: dict[str, GcsTiles] = {}
_meta_cache: dict[tuple[str, str], tuple[float, ObjectMeta | None]] = {}


def get_store(bucket: str) -> GcsTiles:
    with _store_lock:
        store = _stores.get(bucket)
        if store is None:
            store = _stores[bucket] = GcsTiles(bucket)
        return store


def _cached_meta(store, bucket: str, name: str, *, fresh: bool = False) -> ObjectMeta | None:
    """Object metadata, cached a few seconds (a map view reads the same
    PMTiles dozens of times; the pointer is ``no-store`` and the TTL keeps it
    fresh within seconds of a new build). ``fresh`` bypasses the cache."""
    key = (bucket, name)
    now = time.monotonic()
    hit = None if fresh else _meta_cache.get(key)
    if hit and hit[0] > now:
        return hit[1]
    meta = store.meta(name)
    if len(_meta_cache) > 2048:
        _meta_cache.clear()
    _meta_cache[key] = (now + _META_TTL_S, meta)
    return meta


def object_name(scope) -> str | None:
    """The bucket object a request addresses, '' for a tiles URL with no
    object, or None when the request is not for the public tiles at all."""
    path = scope.get("path", "")
    host = ""
    for k, v in scope.get("headers", []):
        if k == b"host":
            host = v.decode("latin-1").split(":")[0].strip().lower()
            break
    th = tiles_host()
    if th and host == th:
        return path.lstrip("/")
    if path.startswith(PATH_PREFIX):
        return path[len(PATH_PREFIX):]
    if path == PATH_PREFIX.rstrip("/"):
        return ""
    return None


def valid_object_name(name: str) -> bool:
    return bool(_OBJECT_RE.match(name)) and ".." not in name.split("/") and "//" not in name


def parse_range(header: str, size: int) -> tuple[int, int] | None | str:
    """``(start, end)`` inclusive for a single satisfiable byte range,
    ``None`` to serve the whole file (no / unsupported / multi-range header —
    allowed by RFC 9110), ``"unsatisfiable"`` for a range past the end."""
    m = _RANGE_RE.match(header.strip()) if header else None
    if not m:
        return None
    first, last = m.group(1), m.group(2)
    if first == "" and last == "":
        return None
    if first == "":  # suffix: the last N bytes
        n = int(last)
        if n == 0:
            return "unsatisfiable"
        return max(0, size - n), size - 1
    start = int(first)
    if start >= size:
        return "unsatisfiable"
    end = int(last) if last else size - 1
    if end < start:
        return None
    return start, min(end, size - 1)


def _https(scope) -> bool:
    if scope.get("scheme") == "https":
        return True
    for k, v in scope.get("headers", []):
        if k == b"x-forwarded-proto":
            return v.decode("latin-1").split(",")[0].strip().lower() == "https"
    return False


def _header(scope, name: bytes) -> str:
    for k, v in scope.get("headers", []):
        if k == name:
            return v.decode("latin-1")
    return ""


class PublicTilesMiddleware:
    def __init__(self, app, store_factory=None):
        self.app = app
        self._store_factory = store_factory  # None → module-level get_store (patchable)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        name = object_name(scope)
        if name is None:
            await self.app(scope, receive, send)
            return
        await self._serve(scope, name, receive, send)

    async def _respond(self, send, status: int, headers: list, body: bytes = b"") -> None:
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": body, "more_body": False})

    def _base_headers(self, scope) -> list:
        h = list(_CORS) + [
            (b"x-content-type-options", b"nosniff"),
            # Served on the app's origin: never let a bucket object run as a page.
            (b"content-security-policy", b"default-src 'none'; sandbox"),
        ]
        if _https(scope):
            h.append((b"strict-transport-security", b"max-age=31536000"))
        return h

    async def _meta(self, store, bucket, name, *, fresh=False):
        return await run_in_threadpool(lambda: _cached_meta(store, bucket, name, fresh=fresh))

    async def _serve(self, scope, name: str, receive, send, *, retried: bool = False) -> None:
        method = scope.get("method", "GET")
        base = self._base_headers(scope)
        if method == "OPTIONS":
            await self._respond(send, 204, base + [
                (b"access-control-allow-methods", b"GET, HEAD, OPTIONS"),
                (b"access-control-allow-headers", b"Range, If-None-Match, If-Range"),
                (b"access-control-max-age", b"86400"),
            ])
            return
        if method not in ("GET", "HEAD"):
            await self._respond(send, 405, base + [(b"allow", b"GET, HEAD, OPTIONS")])
            return
        bucket = tiles_bucket()
        if not name or not bucket or not valid_object_name(name):
            await self._respond(send, 404, base + [(b"content-type", b"text/plain")], b"Not found")
            return
        store = (self._store_factory or get_store)(bucket)
        if await self._serve_computed(scope, name, store, bucket, base, method, send):
            return
        try:
            meta = await self._meta(store, bucket, name)
        except Exception:  # noqa: BLE001 — storage hiccup: a clean 502, logged
            log.warning("public tiles: metadata read failed for %s", name, exc_info=True)
            await self._respond(send, 502, base + [(b"content-type", b"text/plain")], b"Bad gateway")
            return
        if meta is None:
            await self._respond(send, 404, base + [(b"content-type", b"text/plain")], b"Not found")
            return

        inm = _header(scope, b"if-none-match")
        if meta.etag and inm and meta.etag in [t.strip() for t in inm.split(",")]:
            await self._respond(send, 304, self._common(base, meta))
            return
        range_header = _header(scope, b"range")
        if_range = _header(scope, b"if-range").strip()
        if if_range and if_range != meta.etag:  # resumed download of an older build: send it whole
            range_header = ""
        rng = parse_range(range_header, meta.size)
        if rng == "unsatisfiable":
            await self._respond(send, 416, self._common(base, meta) + [
                (b"content-range", f"bytes */{meta.size}".encode()),
            ])
            return
        start, end = rng if rng is not None else (0, meta.size - 1)
        length = max(0, end - start + 1)
        if length > MAX_RELAY_BYTES:
            # Big download: straight from the bucket (see module docstring).
            await self._respond(send, 302, base + [
                (b"location", gcs_object_url(bucket, name).encode("latin-1")),
                (b"cache-control", b"no-store"),
            ])
            return

        first = b""
        if method == "GET" and length:
            first_end = min(start + CHUNK_BYTES - 1, end)
            try:
                first = await run_in_threadpool(store.read, name, start, first_end, meta.generation)
            except Exception:  # noqa: BLE001 — replaced by a rebuild? handled below
                await self._after_failed_first_read(scope, name, receive, send, store, bucket, meta, retried)
                return

        headers = self._common(base, meta) + [(b"content-type", meta.content_type.encode("latin-1"))]
        if meta.content_encoding:
            headers.append((b"content-encoding", meta.content_encoding.encode("latin-1")))
        if rng is not None:
            headers.append((b"content-range", f"bytes {start}-{end}/{meta.size}".encode()))
        headers.append((b"content-length", str(length).encode()))
        await send({"type": "http.response.start", "status": 206 if rng is not None else 200, "headers": headers})
        if method == "HEAD" or length == 0:
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            return
        await self._stream(store, name, meta, first, start, end, receive, send)

    async def _serve_computed(self, scope, name, store, bucket, base, method, send) -> bool:
        """Answer a URL that is computed, not stored (the calque style, its
        vector tiles, raster tiles above the pyramid's top zoom — see
        ``app/api/calque_tiles.py``). False → ``name`` is a plain bucket object."""
        from app.api import calque_tiles

        th = tiles_host()
        host = _header(scope, b"host").strip()
        base_url = calque_tiles.public_base_url(
            "https" if _https(scope) else "http", host,
            bool(th) and host.split(":")[0].lower() == th,
        )
        computed = None
        # Second pass with fresh metadata: a rebuild may have replaced the
        # object since its metadata was cached (that generation is gone).
        for fresh in (False, True):
            try:
                computed = await run_in_threadpool(
                    calque_tiles.resolve, name, store,
                    lambda n, fresh=fresh: _cached_meta(store, bucket, n, fresh=fresh),
                    base_url, _header(scope, b"if-none-match"),
                )
                break
            except Exception:  # noqa: BLE001 — storage hiccup: a clean 502, logged
                if fresh:
                    log.warning("public tiles: computed read failed for %s", name, exc_info=True)
                    await self._respond(send, 502, base + [(b"content-type", b"text/plain")], b"Bad gateway")
                    return True
        if computed is None:
            return False
        headers = base + [(b"cache-control", computed.cache_control.encode("latin-1"))]
        if computed.etag:
            headers.append((b"etag", computed.etag.encode("latin-1")))
            inm = _header(scope, b"if-none-match")
            if computed.status == 200 and inm and computed.etag in [t.strip() for t in inm.split(",")]:
                await self._respond(send, 304, headers)
                return True
        if computed.status not in (204, 304):
            headers.append((b"content-type", computed.content_type.encode("latin-1")))
            headers.append((b"content-length", str(len(computed.body)).encode()))
        if computed.content_encoding:
            headers.append((b"content-encoding", computed.content_encoding.encode("latin-1")))
        await self._respond(send, computed.status, headers, b"" if method == "HEAD" else computed.body)
        return True

    async def _after_failed_first_read(self, scope, name, receive, send, store, bucket, meta, retried) -> None:
        """Nothing sent yet. If a rebuild replaced the object since its
        metadata was cached (that generation is gone), serve the request once
        more from fresh metadata; otherwise a clean 404 / 502."""
        base = self._base_headers(scope)
        if not retried:
            try:
                fresh = await self._meta(store, bucket, name, fresh=True)
            except Exception:  # noqa: BLE001
                log.warning("public tiles: metadata re-read failed for %s", name, exc_info=True)
            else:
                if fresh is None:
                    await self._respond(send, 404, base + [(b"content-type", b"text/plain")], b"Not found")
                    return
                if fresh.generation != meta.generation:
                    await self._serve(scope, name, receive, send, retried=True)
                    return
        log.warning("public tiles: read failed for %s (generation %s)", name, meta.generation)
        await self._respond(send, 502, base + [(b"content-type", b"text/plain")], b"Bad gateway")

    @staticmethod
    def _common(base: list, meta: ObjectMeta) -> list:
        h = base + [
            (b"accept-ranges", b"bytes"),
            (b"cache-control", meta.cache_control.encode("latin-1")),
        ]
        if meta.etag:
            h.append((b"etag", meta.etag.encode("latin-1")))
        if meta.updated is not None:
            h.append((b"last-modified", format_datetime(meta.updated, usegmt=True).encode("latin-1")))
        return h

    async def _stream(self, store, name, meta, first, start, end, receive, send) -> None:
        """Send ``first`` then the remaining chunks; stop on client disconnect."""
        offset = start + len(first)

        async def body() -> None:
            nonlocal offset
            await send({"type": "http.response.body", "body": first, "more_body": offset <= end})
            while offset <= end:
                stop = min(offset + CHUNK_BYTES - 1, end)
                chunk = await run_in_threadpool(store.read, name, offset, stop, meta.generation)
                if not chunk:
                    break
                offset += len(chunk)
                await send({"type": "http.response.body", "body": chunk, "more_body": offset <= end})

        async def watch_disconnect(scope_to_cancel) -> None:
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    scope_to_cancel.cancel()
                    return

        try:
            async with anyio.create_task_group() as tg:
                tg.start_soon(watch_disconnect, tg.cancel_scope)
                await body()
                tg.cancel_scope.cancel()
        except Exception:  # noqa: BLE001 — storage error mid-body: the client sees a short read
            log.warning("public tiles: read failed for %s at %d", name, offset, exc_info=True)
        if offset <= end:
            try:
                await send({"type": "http.response.body", "body": b"", "more_body": False})
            except Exception:  # noqa: BLE001 — the client is already gone
                log.debug("public tiles: client gone before the end of %s", name)
