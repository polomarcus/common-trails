"""Trace network: how rides are melted into the graph, and the published file.

Every test goes through the real chain (runs file → fusion → file) and reads the
file back with an independent decoder. Synthetic rides only, mid-Atlantic.
"""
from __future__ import annotations

import json
import logging
import math
import random
import uuid
from collections import Counter
from datetime import UTC, datetime

import pytest

from app.db.models import Activity
from app.db.session import SessionLocal
from app.jobs.build_trace_network import build_network_file
from app.services import trace_network as tn
from app.services.raw_trace_display import export_raw_geojson
from app.services.trace_network_file import popularity_level, write_network
from tests.trace_network_reader import BIKE, FOOT, DecodedNetwork, metres, read_network

LON, LAT = -40.0, 30.05
KX = 111_195 * math.cos(math.radians(LAT))
KY = 111_195

Run = list[list[float]]


def at(x: float, y: float) -> tuple[float, float]:
    """(lon, lat) of a point ``x`` metres east and ``y`` metres north of the origin."""
    return LON + x / KX, LAT + y / KY


def track(*corners: tuple[float, float], shift: float = 0.0, noise: float = 0.0, seed: int = 0) -> Run:
    """A recording through ``corners`` (metres), one fix every 10 m."""
    rng = random.Random(seed)
    run = []
    for (x0, y0), (x1, y1) in zip(corners, corners[1:], strict=False):
        length = math.hypot(x1 - x0, y1 - y0)
        nx, ny = -(y1 - y0) / length, (x1 - x0) / length
        for i in range(int(length // 10) + 1):
            t = min(1.0, i * 10 / length)
            run.append(list(at(x0 + (x1 - x0) * t + nx * shift + rng.uniform(-noise, noise),
                               y0 + (y1 - y0) * t + ny * shift + rng.uniform(-noise, noise))))
    return run


@pytest.fixture
def publish(tmp_path):
    """``publish((activity, user, sport, run), …)`` → bytes of the published file."""

    def build(*rides: tuple[object, object, str, Run]) -> bytes:
        runs, output = tmp_path / "test.runs", tmp_path / "network.bin"
        with tn.NetworkRunWriter(str(runs)) as writer:
            for ride in rides:
                writer.add(*ride)
        build_network_file(str(runs), str(output))
        return output.read_bytes()

    return build


def around(net: DecodedNetwork, x: float, y: float, radius_m: float = 25) -> set:
    found = net.near(*at(x, y), radius_m)
    assert found, f"no node around ({x}, {y})"
    return found


# ── Fusion ───────────────────────────────────────────────────────────────────

def test_two_noisy_parallel_rides_are_one_path(publish):
    net = read_network(publish(
        ("r1", "u1", "road", track((0, 0), (2000, 0), shift=3, noise=1.5, seed=1)),
        ("r2", "u2", "road", track((0, 0), (2000, 0), shift=-3, noise=1.5, seed=2)),
    ))
    assert 95 <= len(net.nodes) <= 108, "2 km every 20 m: about 100 nodes, not 200"
    twice = popularity_level(passes=2, contributors=2, passes_per_contributor=5)
    assert Counter(n.route for n in net.nodes.values())[twice] >= 95
    assert all(n.offroad == n.running == 0 for n in net.nodes.values())
    # The path runs in the middle of the two recordings.
    assert max(abs(n.lat - LAT) * KY for n in net.nodes.values() if n.route == twice) < 4


def test_two_separate_roads_stay_two_paths(publish):
    net = read_network(publish(
        ("r1", "u1", "road", track((0, 0), (1000, 0))),
        ("r2", "u2", "road", track((0, 30), (1000, 30))),
    ))
    assert net.distance_m(around(net, 0, 0, 10), around(net, 1000, 30, 10)) is None


CROSSING = (
    ("east-west", "u1", "road", track((-500, 0), (500, 0))),
    ("north-south", "u2", "road", track((0, -500), (0, 500))),
)


def test_a_bridge_is_not_a_junction(publish):
    """Two roads cross and nobody ever turned: no link between them."""
    net = read_network(publish(*CROSSING))
    assert around(net, 0, 0), "both roads go through the crossing"
    assert net.distance_m(around(net, -500, 0), around(net, 500, 0)) == pytest.approx(1000, abs=60)
    assert net.distance_m(around(net, 0, -500), around(net, 0, 500)) == pytest.approx(1000, abs=60)
    assert net.distance_m(around(net, -500, 0), around(net, 0, 500)) is None


def test_a_slanting_bridge_is_not_a_junction_either(publish):
    slanting = (450 * math.cos(math.radians(30)), 450 * math.sin(math.radians(30)))
    net = read_network(publish(
        CROSSING[0], ("slanting", "u2", "road", track((-slanting[0], -slanting[1]), slanting))))
    assert net.distance_m(around(net, -500, 0), around(net, 500, 0)) == pytest.approx(1000, abs=60)
    assert net.distance_m(around(net, -500, 0), around(net, *slanting)) is None


@pytest.mark.parametrize("apart", [8, 12])
def test_hairpins_are_not_cut(publish, apart):
    """A climb of six legs of 300 m, side by side, ridden up and down."""
    climb = [(0, 0)]
    for leg in range(6):
        climb += [(300 * (leg % 2 == 0), leg * apart), (300 * (leg % 2 == 0), (leg + 1) * apart)]
    net = read_network(publish(*(
        (f"r{i}", f"u{i}", "road", track(*(climb if i % 2 else climb[::-1]), noise=1.5, seed=i)) for i in range(4))))
    ridden = 6 * (300 + apart)
    assert net.distance_m(around(net, *climb[0], 8), around(net, *climb[-1], 8)) > ridden * 0.75


def test_there_and_back_on_the_same_road_is_one_road(publish):
    net = read_network(publish(("r1", "u1", "road", track((0, 0), (3000, 0), (0, 0), noise=2))))
    assert len([n for n in net.nodes.values() if n.lon < at(2300, 0)[0]]) == pytest.approx(2300 / tn.STEP_M, rel=0.1)
    assert net.distance_m(around(net, 0, 0), around(net, 2000, 0), oneway=True) == pytest.approx(2000, rel=0.05)
    assert net.distance_m(around(net, 2000, 0), around(net, 0, 0), oneway=True) == pytest.approx(2000, rel=0.05)


def test_where_the_recording_stopped_is_not_a_path(publish):
    """A 1 km hole (tunnel, flat battery): the map bridges it, an itinerary must not."""
    net = read_network(publish(("r1", "u1", "road", track((0, 0), (1000, 0)) + track((2000, 400), (3000, 400)))))
    assert net.distance_m(around(net, 0, 0), around(net, 1000, 0)) == pytest.approx(1000, abs=60)
    assert not net.near(*at(1500, 200), 100)
    assert net.distance_m(around(net, 0, 0), around(net, 3000, 400)) is None


def test_a_ride_that_turns_makes_the_junction(publish):
    net = read_network(publish(*CROSSING, ("turning", "u3", "road", track((-300, 0), (0, 0), (0, 300)))))
    assert net.distance_m(around(net, -500, 0), around(net, 0, 500)) == pytest.approx(1000, abs=60)


def test_direction_of_travel(publish):
    """Ridden eastward by one, both ways by another further on, and on foot."""
    net = read_network(publish(
        ("r1", "u1", "road", track((0, 0), (1000, 0))),
        ("r2", "u2", "gravel", track((1000, 0), (600, 0))),
        ("r3", "u3", "running", track((0, 500), (1000, 500))),
    ))
    west, middle, east = around(net, 100, 0), around(net, 700, 0), around(net, 950, 0)
    assert net.distance_m(west, middle, flags=BIKE, oneway=True) is not None
    assert net.distance_m(middle, west, flags=BIKE, oneway=True) is None
    assert net.distance_m(middle, east, flags=BIKE, oneway=True) is not None
    assert net.distance_m(east, middle, flags=BIKE, oneway=True) is not None
    # Runners have no direction, and leave no bike link.
    on_foot = [link for link in net.links if net.nodes[link.a].running]
    assert on_foot and {link.flags for link in on_foot} == {FOOT}


def test_sports_are_counted_apart_on_the_same_path(publish):
    road = track((0, 0), (500, 0))
    net = read_network(publish(
        ("r1", "u1", "road", road), ("r2", "u1", "gravel", road), ("r3", "u1", "mtb", road),
        ("r4", "u1", "offroad", road), ("r5", "u1", "running", road), ("r6", "u1", "swimming", road),
    ))
    levels = Counter((n.route, n.offroad, n.running) for n in net.nodes.values())
    three = popularity_level(passes=3, contributors=1, passes_per_contributor=5)
    assert levels.most_common(1)[0][0] == (1, three, 1)


def test_a_ride_counts_once_however_many_laps(publish):
    square = ((0, 0), (400, 0), (400, 400), (0, 400), (0, 0))
    net = read_network(publish(("laps", "u1", "road", track(*(square + square[1:] * 5), noise=1))))
    assert {n.route for n in net.nodes.values()} == {1}


def test_passes_are_capped_per_contributor(publish, monkeypatch):
    busy, shared = track((0, 0), (400, 0)), track((0, 500), (400, 500))
    rides = [(f"a{i}", "habitual", "road", busy) for i in range(40)]
    rides += [(f"b{i}", f"u{i % 4}", "road", shared) for i in range(40)]

    def levels() -> tuple[int, int]:
        net = read_network(publish(*rides))
        return tuple(max(net.nodes[i].route for i in around(net, 200, y)) for y in (0, 500))

    assert levels() == (1 + int(2 * math.log2(5)), 1 + int(2 * math.log2(20)))
    monkeypatch.setenv("HEATMAP_PASSES_PER_USER_CAP", "0")
    assert levels() == (1 + int(2 * math.log2(40)),) * 2


@pytest.mark.parametrize("eff,level", [(0, 0), (1, 1), (2, 3), (3, 4), (4, 5), (5, 5), (8, 7), (128, 15), (9000, 15)])
def test_popularity_levels(eff, level):
    assert popularity_level(eff, contributors=eff, passes_per_contributor=5) == level


def test_links_stay_short_across_a_latitude_band(publish):
    """The build scales longitudes per 0.1° of latitude. At a boundary, the same
    abscissa is another place, kilometres away here: the prototype could jump
    there, a link nobody ever rode."""
    boundary = (30.1 - LAT) * KY
    ratio = math.cos(math.radians(30.05)) / math.cos(math.radians(30.15))
    other = (LON * ratio - LON) * KX  # same abscissa, seen from the northern band
    assert abs(other) > 3_000
    net = read_network(publish(
        ("r1", "u1", "road", track((other, boundary - 500), (other, boundary + 500))),
        ("r2", "u2", "road", track((0, boundary - 500), (0, boundary + 500))),
    ))
    assert max(map(net.length_m, net.links)) < 45
    assert net.distance_m(around(net, 0, boundary - 490), around(net, 0, boundary + 490)) == pytest.approx(980, abs=60)
    assert net.distance_m(around(net, 0, boundary - 490), around(net, other, boundary + 490)) is None


# ── Privacy ──────────────────────────────────────────────────────────────────

def test_min_users_floor_hides_what_too_few_rode(publish, monkeypatch):
    rides = (
        ("r1", "u1", "road", track((0, 0), (1000, 0))),
        ("r2", "u2", "road", track((0, 0), (500, 0))),
        ("r3", "u3", "running", track((500, 0), (1000, 0))),  # 2 people, but not in the same sport
        ("r4", "u1", "road", track((0, 0), (1000, 0))),  # 2 rides, same person
    )
    assert read_network(publish(*rides)).near(*at(900, 0), 25)
    monkeypatch.setenv("HEATMAP_MIN_USERS", "2")
    net = read_network(publish(*rides))
    assert around(net, 250, 0)
    assert max(n.lon for n in net.nodes.values()) < at(530, 0)[0]
    assert {n.running for n in net.nodes.values()} == {0}


def test_nothing_identifies_a_ride_or_a_person(publish, caplog):
    """Same rides, other ids: the same file, to the byte. And no id in the logs."""
    caplog.set_level(logging.DEBUG)

    def rides(activity_ids, user_ids):
        return [(activity_ids[i], user_ids[i % 3], "gravel", track((0, 0), (800, 0), (800, 600), noise=2, seed=i))
                for i in range(6)]

    uuids = [str(uuid.uuid4()) for _ in range(9)]
    data = publish(*rides(uuids[:6], uuids[6:]))
    assert publish(*rides(range(9_000_000, 9_000_006), ["zoe", "abel", "marc"])) == data
    raw = b"".join([data, json.dumps(read_network(data).index).encode(), caplog.text.encode()])
    assert "trace network" in caplog.text
    assert not [i for i in [*uuids, "zoe", "abel", "marc", "9000001"] if i.encode() in raw]
    assert set(read_network(data).index) == {"v", "z", "extent", "groups", "tiles"}


@pytest.fixture
def activities():
    """Insert dated, consented rides; the test file has its own database."""
    ids = []

    def insert(user: str, *runs: Run, sport: str = "road", **columns) -> None:
        db = SessionLocal()
        for run in runs:
            row = Activity(**{
                "user_id": user, "provider": "file", "source": "manual_upload", "sport": sport,
                "activity_date": datetime(2026, 5, 4, tzinfo=UTC), "contribute_heatmap": True,
                "geometry_geojson": json.dumps({"type": "LineString", "coordinates": run}), **columns})
            db.add(row)
            db.flush()
            ids.append(row.id)
        db.commit()
        db.close()

    yield insert
    db = SessionLocal()
    db.query(Activity).filter(Activity.id.in_(ids)).delete()
    db.commit()
    db.close()


def _export(tmp_path) -> DecodedNetwork:
    """The rides need some GPS noise: a line straight to the tenth of a millimetre is
    what the export draws over a hole in the recording."""
    db = SessionLocal()
    try:
        export_raw_geojson(db, str(tmp_path / "x.geojsonl"), network_runs_path=str(tmp_path / "x.runs"))
    finally:
        db.close()
    build_network_file(str(tmp_path / "x.runs"), str(tmp_path / "x.bin"))
    return read_network((tmp_path / "x.bin").read_bytes())


def test_both_ends_of_a_ride_are_masked(activities, tmp_path):
    home, work = (0, 0), (3000, 0)
    activities("u1", *(track(home, (3000, 1), noise=2, seed=i) for i in range(5)))
    activities("u2", track((0, 1000), (3000, 1000)), contribute_heatmap=False)
    activities("u2", track((0, 2000), (3000, 2000)), source="strava_api")
    net = _export(tmp_path)
    for end in (home, work):
        nearest = min(metres((n.lon, n.lat), at(*end)) for n in net.nodes.values())
        # 200 m around the first fixes, which spread over up to 100 m.
        assert 195 < nearest < 330
    # Only what the community map may show.
    assert max(n.lat for n in net.nodes.values()) < at(0, 100)[1]


def test_the_export_gate_applies_to_the_network(activities, tmp_path, monkeypatch):
    monkeypatch.setenv("HEATMAP_MIN_USERS", "2")
    activities("u1", track((0, 0), (4000, 0), noise=1))
    activities("u2", track((0, 0), (2000, 0), noise=1))
    net = _export(tmp_path)
    assert around(net, 1000, 0)
    assert max(n.lon for n in net.nodes.values()) < at(1900, 0)[0], "alone beyond 2 km"


def test_the_gate_counts_per_sport_like_the_map(activities, tmp_path, monkeypatch):
    """One gravel rider and one mountain biker: two people, but one per sport."""
    monkeypatch.setenv("HEATMAP_MIN_USERS", "2")
    for sport, far, near in (("gravel", "u1", "u2"), ("mtb", "u3", "u4")):
        activities(far, track((0, 0), (4000, 0), noise=1), sport=sport)
        activities(near, track((0, 0), (2000, 0), noise=1), sport=sport)
    net = _export(tmp_path)
    assert around(net, 1000, 0)
    assert max(n.lon for n in net.nodes.values()) < at(1900, 0)[0]


def test_the_map_bridges_a_hole_the_network_does_not(activities, tmp_path):
    activities("u1", track((0, 0), (2000, 0), noise=1) + track((3000, 0), (5000, 0), noise=1))
    net = _export(tmp_path)
    lines = [json.loads(line)["geometry"]["coordinates"] for line in (tmp_path / "x.geojsonl").read_text().splitlines()]
    hole = at(2100, 0)[0], at(2900, 0)[0]
    assert any(a[0] < hole[0] and b[0] > hole[1] for line in lines for a, b in zip(line, line[1:], strict=False))
    assert not [n for n in net.nodes.values() if hole[0] < n.lon < hole[1]]


# ── File ─────────────────────────────────────────────────────────────────────

def test_links_go_from_tile_to_tile(publish):
    """A z11 tile corner (796, 844), crossed in both directions."""
    corner_lon = 796 / 2048 * 360 - 180
    corner_lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * 844 / 2048))))
    x, y = (corner_lon - LON) * KX, (corner_lat - LAT) * KY
    net = read_network(publish(
        ("r1", "u1", "road", track((x - 300, y + 100), (x + 300, y + 100))),  # west → east
        ("r2", "u1", "road", track((x + 100, y + 300), (x + 100, y - 300))),  # north → south
        ("r3", "u1", "road", track((x + 300, y - 200), (x - 300, y - 200))),  # east → west
    ))
    crossing = [link for link in net.links if link.a[:2] != link.b[:2]]
    assert len(crossing) == 3 and max(map(net.length_m, net.links)) < 45
    for start, end in (((-280, 100), (280, 100)), ((100, 280), (100, -280)), ((280, -200), (-280, -200))):
        there = around(net, x + start[0], y + start[1]), around(net, x + end[0], y + end[1])
        assert net.distance_m(*there, oneway=True) == pytest.approx(560, abs=60)
        assert net.distance_m(*reversed(there), oneway=True) is None


def test_write_then_read(tmp_path):
    """Every node and link of the graph is in the file, at its place."""
    rng = random.Random(7)
    network = tn.TraceNetwork()
    for ride in range(30):
        corners = [(rng.uniform(-9000, 9000), rng.uniform(-9000, 9000)) for _ in range(4)]
        group = ride % 3
        network.add_run(tn.NetworkRun(ride, ride % 7, group, tn.resample(track(*corners, noise=2, seed=ride))))

    stats = write_network(network, str(tmp_path / "a.bin"), passes_per_contributor=5, min_contributors=1)
    data = (tmp_path / "a.bin").read_bytes()
    net = read_network(data)
    assert (stats.nodes, stats.links, stats.size_bytes) == (len(network), len(network.links), len(data))
    assert (len(net.nodes), len(net.links), len(net.index["tiles"])) == (stats.nodes, stats.links, stats.tiles)
    assert stats.tiles > 1

    # Match by position (a z11 tile / 16384 is about 1 m here).
    grid: dict[tuple[int, int], list] = {}
    for node_id, n in net.nodes.items():
        grid.setdefault((round(n.lon * KX / 5), round(n.lat * KY / 5)), []).append(node_id)
    found = {}
    for node in range(len(network)):
        lon, lat = network.position(node)
        cx, cy = round(lon * KX / 5), round(lat * KY / 5)
        sector = round(network.axis_deg(node) / 11.25) % 16
        close = [i for gx in (-1, 0, 1) for gy in (-1, 0, 1) for i in grid.get((cx + gx, cy + gy), ())
                 if metres((net.nodes[i].lon, net.nodes[i].lat), (lon, lat)) < 1.3 and net.nodes[i].axis == sector]
        assert close, "a node is missing, or misplaced"
        found[node] = set(close)
        levels = [popularity_level(network.passes(node, g), network.contributor_count(node, g), 5) for g in range(3)]
        assert levels in [[net.nodes[i].route, net.nodes[i].offroad, net.nodes[i].running] for i in close]
    links = {(link.a, link.b): link.flags for link in net.links}
    links |= {(b, a): f & 4 | (f & 1) << 1 | (f & 2) >> 1 for (a, b), f in links.items()}
    for key, flags in network.links.items():
        assert flags in {links.get((a, b)) for a in found[key >> 32] for b in found[key & 0xFFFFFFFF]}


def test_same_rides_same_file(publish):
    rides = [(i, i % 2, "road", track((0, 0), (900, 0), (900, 900), noise=3, seed=i)) for i in range(4)]
    assert publish(*rides) == publish(*rides)


def test_no_ride_is_an_empty_network(publish):
    assert read_network(publish()).nodes == {}


# ── Temporary file ───────────────────────────────────────────────────────────

def test_runs_file_round_trip(tmp_path):
    path = str(tmp_path / "x.runs")
    first, second = track((0, 0), (500, 0)), track((500, 0), (500, 90))
    with tn.NetworkRunWriter(path) as writer:
        writer.add("ride-a", "u1", "road", first)
        writer.add("ride-a", "u1", "road", second)
        writer.add("ride-b", "u2", "running", first)
        writer.add("ride-c", "u1", "mtb", first)
        writer.add("ride-d", "u1", "mtb", first[:1])  # one point: nothing to draw
    runs = list(tn.read_runs(path))
    assert [(r.ride, r.contributor, r.group) for r in runs] == [
        (0, 0, tn.ROUTE), (0, 0, tn.ROUTE), (1, 1, tn.RUNNING), (2, 0, tn.OFFROAD)]
    for run, source in zip(runs, (first, second, first, first), strict=True):
        assert run.points == [pytest.approx(p, abs=6e-8) for p in tn.resample(source)]


def test_a_truncated_runs_file_is_an_error(tmp_path):
    path = tmp_path / "x.runs"
    with tn.NetworkRunWriter(str(path)) as writer:
        writer.add("a", "u", "road", track((0, 0), (500, 0)))
    path.write_bytes(path.read_bytes()[:-5])
    with pytest.raises(ValueError, match="truncated"):
        list(tn.read_runs(str(path)))
