"""In-memory public heatmap bucket for the publication tests: generations,
``if_generation_match`` and creation dates behave like GCS."""
from __future__ import annotations

import json
from datetime import UTC, datetime

from google.api_core.exceptions import PreconditionFailed


class FakeBucketStore:
    def __init__(self):
        self.objects: dict[str, tuple[bytes, int, datetime]] = {}
        # time_created stamped on every write (GCS sets it per generation).
        # Default = BEFORE every test snapshot start, i.e. "an old build".
        self.clock = datetime(2026, 11, 5, 9, 0, tzinfo=UTC)
        # Simulates the client's auto-retry after a LOST response: the pointer
        # rewrite is APPLIED, then the retried request gets a 412.
        self.lose_pointer_rewrite_response = False
        self._gen = 0
        self.rewrites: list[str] = []
        self.headers: dict[str, tuple[str | None, str | None]] = {}  # content type, cache control
        self.written_names: list[str] = []
        # Optional hook run right BEFORE a pointer rewrite (simulates a
        # concurrent build publishing between our read and our write).
        self.before_pointer_rewrite = None
        # Uploads of a file whose name starts like this fail.
        self.refuse_uploads: str | None = None

    def put(self, name: str, data: bytes) -> None:
        self._gen += 1
        self.objects[name] = (data, self._gen, self.clock)
        self.written_names.append(name)

    def pointer(self) -> dict:
        return json.loads(self.objects["heatmap-display.json"][0])


class _Blob:
    def __init__(self, store: FakeBucketStore, name: str):
        self.store = store
        self.name = name
        self.cache_control = None

    @property
    def time_created(self):
        obj = self.store.objects.get(self.name)
        return obj[2] if obj else None

    @property
    def generation(self):
        obj = self.store.objects.get(self.name)
        return obj[1] if obj else None

    def upload_from_filename(self, path, content_type=None):
        if self.name.startswith(self.store.refuse_uploads or "\0"):
            raise ConnectionError("upload refused")
        self.store.headers[self.name] = (content_type, self.cache_control)
        with open(path, "rb") as fh:
            self.store.put(self.name, fh.read())

    def upload_from_string(self, data, content_type=None):
        self.store.put(self.name, data.encode() if isinstance(data, str) else data)

    def download_as_bytes(self, if_generation_match=None):
        data, gen, _created = self.store.objects[self.name]
        if if_generation_match is not None and gen != if_generation_match:
            raise PreconditionFailed("generation mismatch")
        return data

    def rewrite(self, source, if_generation_match=None):
        if self.name == "heatmap-display.json" and self.store.before_pointer_rewrite:
            hook, self.store.before_pointer_rewrite = self.store.before_pointer_rewrite, None
            hook()
        self.store.rewrites.append(self.name)
        if if_generation_match is not None and (self.generation or 0) != if_generation_match:
            raise PreconditionFailed("generation mismatch")
        self.store.put(self.name, self.store.objects[source.name][0])
        if self.name == "heatmap-display.json" and self.store.lose_pointer_rewrite_response:
            self.store.lose_pointer_rewrite_response = False
            raise PreconditionFailed("412 on the auto-retry of an applied write")

    def delete(self):
        self.store.objects.pop(self.name, None)


class _Bucket:
    def __init__(self, store: FakeBucketStore):
        self.store = store

    def blob(self, name):
        return _Blob(self.store, name)

    def get_blob(self, name):
        return _Blob(self.store, name) if name in self.store.objects else None

    def list_blobs(self, prefix=""):
        return [_Blob(self.store, n) for n in list(self.store.objects) if n.startswith(prefix)]


class _Client:
    def __init__(self, store):
        self._bucket = _Bucket(store)

    def bucket(self, _name):
        return self._bucket


def use_fake_bucket(monkeypatch) -> FakeBucketStore:
    """Every ``storage.Client()`` of the test reads and writes the returned store."""
    from google.cloud import storage

    store = FakeBucketStore()
    monkeypatch.setattr(storage, "Client", lambda *a, **k: _Client(store))
    monkeypatch.setenv("HEATMAP_GCS_BUCKET", "test-heatmap-bucket")
    return store
