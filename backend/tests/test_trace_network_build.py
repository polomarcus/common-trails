"""The trace network in the heatmap build: published with the heatmap, announced
by the pointer, and never able to stop the heatmap.

Drives the REAL ``build_pmtiles.main`` (database, export, fusion, publication) on
synthetic mid-Atlantic rides. Only tippecanoe and the bucket are replaced.
"""
from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta

import pytest

from app.db.models import Activity
from app.db.session import SessionLocal
from app.jobs import build_pmtiles as bp
from app.jobs import build_trace_network as btn
from tests.fake_heatmap_bucket import FakeBucketStore, use_fake_bucket
from tests.trace_network_reader import read_network

LON, LAT = -40.0, 30.05
USERS = ("network-rider-a", "network-rider-b")


@pytest.fixture(scope="module", autouse=True)
def rides(_fresh_database):
    """Two riders on the same 5 km road."""
    db = SessionLocal()
    for i, user in enumerate(USERS * 2):
        db.add(Activity(
            user_id=user, provider="file", source="manual_upload", sport="road", contribute_heatmap=True,
            activity_date=datetime(2026, 5, 1 + i, tzinfo=UTC),
            geometry_geojson=json.dumps({"type": "LineString", "coordinates": [
                [LON + (j % 3) * 1e-5, LAT + j * 1e-4] for j in range(450)]})))
    db.commit()
    yield [r.id for r in db.query(Activity).filter(Activity.user_id.in_(USERS))]
    db.query(Activity).filter(Activity.user_id.in_(USERS)).delete()
    db.commit()
    db.close()


@pytest.fixture
def store(monkeypatch) -> FakeBucketStore:
    monkeypatch.setattr(bp.shutil, "which", lambda _n: "/usr/bin/tippecanoe")

    def tippecanoe(_geojson, output, *_a, **_k):
        with open(output, "wb") as f:
            f.write(b"PMTILES of the test")

    monkeypatch.setattr(bp, "run_tippecanoe", tippecanoe)
    return use_fake_bucket(monkeypatch)


@pytest.fixture
def build(store, tmp_path):
    """Run a whole build; returns the pointer it published."""
    def run() -> dict:
        store.clock = datetime.now(UTC) + timedelta(seconds=1)  # objects of THIS build
        bp.main(str(tmp_path), 6, 15, 1)
        pointer = store.pointer()
        # Whatever happened to the network, the heatmap is out.
        assert pointer["latest_url"].rsplit("/", 1)[1] in store.objects
        assert store.objects["heatmap-display.pmtiles"][0] == b"PMTILES of the test"
        assert store.objects["stats.json"]
        # No intermediate file left: /tmp is the job's memory, and the runs file holds ranks.
        assert {p.name for p in tmp_path.iterdir()} <= {
            "heatmap-display.pmtiles", "stats.json", "trace-network.bin"}
        return pointer
    return run


def networks(store: FakeBucketStore) -> list[str]:
    return sorted(n for n in store.objects if n.startswith("trace-network"))


def test_the_pointer_announces_the_network_of_this_build(build, store, tmp_path, monkeypatch, rides, caplog):
    monkeypatch.setenv("HEATMAP_PUBLIC_BASE_URL", "https://maps.example/tiles")
    caplog.set_level(logging.DEBUG)
    pointer = build()
    (name,) = networks(store)
    assert pointer["network_url"] == f"https://maps.example/tiles/{name}"
    # Same versioning as the PMTiles: hour + fingerprint of the bytes.
    data = store.objects[name][0]
    assert name == f"trace-network-{bp._pmtiles_version_id(data)}.bin"
    assert store.headers[name] == ("application/octet-stream", "public, max-age=31536000, immutable")
    # 5 km minus the two masked ends, seen by both riders.
    net = read_network(data)
    assert 200 < len(net.nodes) < 240
    assert {n.route for n in net.nodes.values()} <= {4, 5}
    # The local site gets the same file (``make pmtiles`` copies it).
    assert (tmp_path / "trace-network.bin").read_bytes() == data
    for secret in (*USERS, *rides):
        assert secret.encode() not in data and secret not in caplog.text


def _no_file(monkeypatch, _store):
    """The runs file cannot be written: the EXPORT must go on."""
    def full_disk(*_a):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr("app.services.trace_network._pack_points", full_disk)


def _too_many_runs(monkeypatch, _store):
    """/tmp is the RAM of the job, and the export is using most of it."""
    monkeypatch.setattr("app.services.trace_network.MAX_RUNS_BYTES", 100)


def _no_fusion(monkeypatch, _store):
    def broken(*_a, **_k):
        raise MemoryError
    monkeypatch.setattr(btn, "build_network_file", broken)


def _no_upload(_monkeypatch, store):
    store.refuse_uploads = "trace-network-"


@pytest.mark.parametrize("failure", [_no_file, _too_many_runs, _no_fusion, _no_upload])
def test_a_failed_network_never_stops_the_heatmap(build, store, monkeypatch, caplog, failure):
    """The pointer then has no network at all: not the previous build's either,
    which is deleted like the previous snapshot (GDPR)."""
    first = build()
    assert first["network_url"] and len(networks(store)) == 1
    # As if that build was an hour old.
    store.objects = {n: (d, g, c - timedelta(hours=1)) for n, (d, g, c) in store.objects.items()}

    failure(monkeypatch, store)
    pointer = build()
    assert pointer["snapshot_started_at"] > first["snapshot_started_at"]
    assert "network_url" not in pointer
    assert networks(store) == []
    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert errors and all(m.startswith("trace network: ") for m in errors)


def test_the_previous_network_goes_with_the_previous_snapshot(build, store, monkeypatch):
    build()
    (before,) = networks(store)
    store.objects = {n: (d, g, c - timedelta(hours=1)) for n, (d, g, c) in store.objects.items()}
    monkeypatch.setenv("HEATMAP_PASSES_PER_USER_CAP", "1")  # another network
    pointer = build()
    assert networks(store) == [pointer["network_url"].rsplit("/", 1)[1]] != [before]


def test_switched_off(build, store, monkeypatch, tmp_path, caplog):
    build()
    store.objects = {n: (d, g, c - timedelta(hours=1)) for n, (d, g, c) in store.objects.items()}
    monkeypatch.setenv("HEATMAP_TRACE_NETWORK", "false")
    monkeypatch.setattr("app.services.raw_trace_display.NetworkRunWriter", None)  # not even opened
    assert "network_url" not in build()
    assert networks(store) == []
    assert not (tmp_path / "trace-network.bin").exists(), "the local site must not keep the old one"
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


@pytest.mark.parametrize("value,enabled", [
    (None, True), ("", True), ("true", True), ("false", False), (" FALSE ", False), ("0", False)])
def test_switch_values(monkeypatch, value, enabled):
    if value is None:
        monkeypatch.delenv("HEATMAP_TRACE_NETWORK", raising=False)
    else:
        monkeypatch.setenv("HEATMAP_TRACE_NETWORK", value)
    assert btn.network_enabled() is enabled


# ── Own process ──────────────────────────────────────────────────────────────

def test_the_isolated_build_gives_the_same_file(build, store, monkeypatch):
    """The real spawned children (export, then fusion), as in prod."""
    in_process = store.objects[build()["network_url"].rsplit("/", 1)[1]][0]
    monkeypatch.setenv("HEATMAP_EXPORT_ISOLATED", "true")
    assert store.objects[build()["network_url"].rsplit("/", 1)[1]][0] == in_process


def _runs(tmp_path) -> str:
    path = tmp_path / "x.runs"
    path.write_bytes(b"not a runs file")
    return str(path)


def test_a_dead_child_is_an_error_not_a_crash(tmp_path, caplog):
    runs, output = _runs(tmp_path), str(tmp_path / "out.bin")
    assert btn.try_build_network_file(runs, output, isolated=True) is None
    assert "child process exited 1" in caplog.text
    assert list(tmp_path.iterdir()) == []


def test_a_stuck_child_is_killed(tmp_path, caplog, monkeypatch):
    monkeypatch.setattr(btn, "MAX_SECONDS", 0.01)  # not even the time to start
    assert btn.try_build_network_file(_runs(tmp_path), str(tmp_path / "out.bin"), isolated=True) is None
    assert "killed after" in caplog.text
    assert list(tmp_path.iterdir()) == []
