"""Synthetic trace network for the browser tests: ``e2e/fixtures/trace-network.bin``.

    cd backend && python -m scripts.make_trace_network_fixture

INVENTED rides, in the open sea south of Sète: nobody rode there. They go through
the real build (runs file → fusion → published file), seeded, so the same code
always gives the same network. ``tests/test_trace_network_fixture.py`` fails when
the committed file is out of date: run this script again.

A grid of 10 km × 10 km, one line every 2 km. A place is (column, row) from the
south-west corner; ``place(column, row)`` gives its (lon, lat):

    place             lon, lat              what is there
    START  (0, 0)     3.98000, 42.89500     south-west corner
    END    (5, 5)     4.10285, 42.98493     north-east corner

    From START to END:
    * by road, along the south then the east side: the busiest (3 riders);
    * by road, along the west then the north side (2 riders);
    * by road, along row 3, ONE WAY: 10 rides eastward, none back;
    * by road, along column 3, and along row 1 (1 rider each);
    * off-road (gravel + MTB), along column 1 then row 4 (3 riders).

    BRIDGE (3, 1)     4.05371, 42.91299     column 3 and row 1 cross, nobody turned
                                            there: no link between the two roads.
    RUNNERS (-1, 3.5) 3.95543, 42.95795     a square west of the grid, on foot only:
                                            no bike within 2 km.

The grid straddles the corner of four z11 tiles (4.04297, 42.94034), so links cross
from tile to tile, and the 42.9° parallel, where the build changes its longitude
scale.
"""
from __future__ import annotations

import math
import random
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from app.services.trace_network import NetworkRunWriter, TraceNetwork, read_runs
from app.services.trace_network_file import NetworkFileStats, write_network

DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "e2e" / "fixtures" / "trace-network.bin"

SOUTH_WEST = (3.98, 42.895)
LINE_SPACING_M = 2_000.0
M_PER_DEG_LAT = 111_195.0
M_PER_DEG_LON = M_PER_DEG_LAT * math.cos(math.radians(42.94))

Place = tuple[float, float]

START: Place = (0, 0)
END: Place = (5, 5)
BRIDGE: Place = (3, 1)
RUNNERS: Place = (-1, 3.5)


@dataclass(frozen=True)
class Outing:
    rider: int
    sport: str
    path: tuple[Place, ...]
    there: int  # rides in this direction
    back: int = 0  # rides in the other one


SOUTH_EAST = (START, (5, 0), END)
NORTH_WEST = (START, (0, 5), END)
ROW_3 = (START, (0, 3), (5, 3), END)
GRAVEL = (START, (1, 0), (1, 4), (4, 4), (4, 5), END)
RUNNING_LOOP = ((0, 2.5), (0, 3), (-1, 3), (-1, 4), (0, 4), (0, 3.5))

OUTINGS = (
    Outing(1, "road", SOUTH_EAST, there=6, back=4),
    Outing(2, "road", SOUTH_EAST, there=4, back=2),
    Outing(3, "road", SOUTH_EAST, there=2),
    Outing(2, "road", NORTH_WEST, there=3, back=2),
    Outing(4, "road", NORTH_WEST, there=2),
    Outing(4, "road", ROW_3, there=5),
    Outing(5, "road", ROW_3, there=5),
    Outing(5, "road", (START, (3, 0), (3, 5), END), there=1, back=1),
    Outing(6, "road", (START, (0, 1), (5, 1), END), there=1, back=1),
    Outing(6, "gravel", GRAVEL, there=3, back=1),
    Outing(7, "mtb", GRAVEL, there=2),
    Outing(8, "gravel", GRAVEL, there=1, back=1),
    Outing(9, "running", RUNNING_LOOP, there=4, back=2),
    Outing(10, "running", RUNNING_LOOP, there=2),
)


def place(column: float, row: float) -> tuple[float, float]:
    """(lon, lat) of a place of the grid."""
    return (SOUTH_WEST[0] + column * LINE_SPACING_M / M_PER_DEG_LON,
            SOUTH_WEST[1] + row * LINE_SPACING_M / M_PER_DEG_LAT)


def _track(path: tuple[Place, ...], rng: random.Random) -> list[tuple[float, float]]:
    """One recording of ``path``: a fix every 25 m, a few metres of GPS noise."""
    shift_x, shift_y = rng.uniform(-3, 3), rng.uniform(-3, 3)
    track = []
    for (c0, r0), (c1, r1) in zip(path, path[1:], strict=False):
        fixes = round(math.hypot(c1 - c0, r1 - r0) * LINE_SPACING_M / 25)
        for i in range(fixes):
            lon, lat = place(c0 + (c1 - c0) * i / fixes, r0 + (r1 - r0) * i / fixes)
            track.append((lon + (shift_x + rng.uniform(-1.5, 1.5)) / M_PER_DEG_LON,
                          lat + (shift_y + rng.uniform(-1.5, 1.5)) / M_PER_DEG_LAT))
    track.append(place(*path[-1]))
    return track


def write_fixture(output: Path) -> NetworkFileStats:
    rng = random.Random(20261230)
    with tempfile.TemporaryDirectory() as tmp:
        runs_path = str(Path(tmp) / "fixture.runs")
        with NetworkRunWriter(runs_path) as runs:
            ride = 0
            for outing in OUTINGS:
                for i in range(outing.there + outing.back):
                    path = outing.path if i < outing.there else outing.path[::-1]
                    runs.add(ride, outing.rider, outing.sport, _track(path, rng))
                    ride += 1
        network = TraceNetwork()
        for run in read_runs(runs_path):
            network.add_run(run)
    return write_network(network, str(output), passes_per_contributor=5, min_contributors=1)


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUTPUT
    print(target, write_fixture(target))
