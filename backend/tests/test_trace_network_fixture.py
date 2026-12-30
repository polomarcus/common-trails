"""``e2e/fixtures/trace-network.bin``: up to date, and as its script describes it."""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from scripts import make_trace_network_fixture as fixture
from tests.trace_network_reader import BIKE, FOOT, DecodedNetwork, read_network


@pytest.fixture(scope="module")
def net(tmp_path_factory) -> DecodedNetwork:
    path = tmp_path_factory.mktemp("fixture") / "network.bin"
    fixture.write_fixture(path)
    return read_network(path.read_bytes())


def test_the_committed_file_is_up_to_date(net):
    for parent in Path(__file__).resolve().parents:
        committed = parent / "e2e" / "fixtures" / "trace-network.bin"
        if committed.is_file():
            break
    else:
        # Mounted by scripts/test-backend.sh: in CI its absence is a failure.
        if os.environ.get("CI"):
            pytest.fail("e2e/fixtures/trace-network.bin not mounted in CI")
        pytest.skip("e2e/fixtures/trace-network.bin not mounted")
    # Compared decoded: the gzip bytes depend on the zlib build.
    actual = read_network(committed.read_bytes())
    assert (actual.nodes, actual.links) == (net.nodes, net.links), (
        "out of date: cd backend && python -m scripts.make_trace_network_fixture")


def near(net: DecodedNetwork, column: float, row: float) -> set:
    return net.near(*fixture.place(column, row), 30)


def test_documented_places(net):
    """The coordinates in the script's docstring are the ones the browser tests use."""
    for name in ("START", "END", "BRIDGE", "RUNNERS"):
        lon, lat = fixture.place(*getattr(fixture, name))
        assert f"{lon:.5f}, {lat:.5f}" in fixture.__doc__
    assert len(net.index["tiles"]) == 4


def test_several_ways_from_start_to_end(net):
    start, end = near(net, *fixture.START), near(net, *fixture.END)
    assert net.distance_m(start, end, flags=BIKE, oneway=True) == pytest.approx(20_000, abs=300)
    sides = {"south-east": near(net, 4, 0), "north-west": near(net, 0, 4.5), "row 3": near(net, 2, 3)}
    for middle in sides.values():
        there = net.distance_m(start, middle, oneway=True) + net.distance_m(middle, end, oneway=True)
        assert there == pytest.approx(20_000, abs=300)
    levels = {name: max(net.nodes[n].route for n in nodes) for name, nodes in sides.items()}
    assert levels["south-east"] > levels["north-west"]
    assert net.distance_m(near(net, 4, 3), near(net, 1, 3), oneway=True) > 15_000, "row 3 is one way"
    gravel = [net.nodes[n] for n in near(net, 2.5, 4)]
    assert gravel and all(n.offroad and not n.route for n in gravel)


def test_the_bridge_has_no_junction(net):
    # 360 m apart on the ground, 11 km by the roads somebody rode.
    south, east = near(net, 3, 0.85), near(net, 3.15, 1)
    assert net.distance_m(south, east) > 10_000


def test_the_square_is_for_runners_only(net):
    square, column_0 = near(net, *fixture.RUNNERS), near(net, 0, 3)
    assert net.distance_m(square, column_0, flags=FOOT) == pytest.approx(3_000, abs=150)
    assert net.distance_m(square, column_0, flags=BIKE) is None
    assert not [n for n in net.near(*fixture.place(*fixture.RUNNERS), 1_900) if
                net.nodes[n].route or net.nodes[n].offroad]
