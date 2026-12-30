"""Trace network: every community ride melted into ONE graph of paths already ridden.

The browser proposes itineraries on this graph, so a proposal only ever follows
links somebody really rode. A junction exists only if somebody turned there: two
roads that cross on a bridge stay two separate paths.

Two steps, in two processes (``app/jobs/build_trace_network.py`` says why):

1. ``NetworkRunWriter``: during pass 2 of ``raw_trace_display.export_raw_geojson``,
   write the sub-runs the map draws (ALREADY masked and gated) to a compact
   temporary file, one point every ``STEP_M``.
2. ``TraceNetwork``: read that file back and melt the rides into nodes (a spot
   on a path, with an axis) and links (somebody went from one node to the next).

The published format is written by ``trace_network_file``. Ride and contributor
RANKS live only in the temporary file and in memory: they are counted, never
published, never logged.
"""
from __future__ import annotations

import contextlib
import itertools
import logging
import math
import os
import struct
import zlib
from array import array
from collections.abc import Iterator, Sequence
from typing import NamedTuple

log = logging.getLogger(__name__)

# Order = the published format (``groups`` in the file's index).
SPORT_GROUPS = ("route", "offroad", "running")
ROUTE, OFFROAD, RUNNING = range(3)
GROUP_OF_SPORT = {"road": ROUTE, "gravel": OFFROAD, "mtb": OFFROAD, "offroad": OFFROAD, "running": RUNNING}

# Constants tuned on a bench (itineraries compared with rides kept aside): change
# them only with a new measurement.
STEP_M = 20.0  # spacing of the points along a ride, hence of the nodes along a path
MAX_LATERAL_M = 12.0  # GPS noise: two passes this close, same axis, are one path
MAX_ALONG_M = STEP_M * 0.6
MIN_AXIS_COS = math.cos(math.radians(25))
ANCHOR_SAMPLES = 60  # passes averaged into a node's position
MAX_GAP_M = 300.0  # nothing recorded for longer than this: nobody knows the way in between
# A ride that comes back beside itself within this many steps, the other way, is on the
# next leg of a hairpin road, not on the same path: melting them would cut the hairpin.
HAIRPIN_STEPS = (4, 30)
FOLLOW_BONUS_M = 4.0  # between two parallel paths, stay on the one the ride follows
CONTRIBUTORS_COUNTED = 16  # distinct contributors remembered per node and group

_REACH_M = math.hypot(MAX_LATERAL_M, MAX_ALONG_M)  # no match beyond
_CELL_M = 40.0  # search grid: speed and memory only, the result does not depend on it
_M_PER_DEG_LAT = 111_195.0
_BANDS_PER_DEG = 10  # one longitude scale per 0.1° of latitude
_MAX_PASSES = 65_535  # array("H")

# Direction of a link, relative to its (u, v) order. Runners go both ways anywhere.
BIKE_FORWARD, BIKE_BACKWARD, ON_FOOT = 1, 2, 4

Point = tuple[float, float]  # (lon, lat)


def resample(run: Sequence[Sequence[float]], step_m: float = STEP_M) -> list[Point]:
    """Points every ``step_m`` metres along ``run``, first point included."""
    lon0, lat0 = run[0][0], run[0][1]
    kx = _M_PER_DEG_LAT * math.cos(math.radians(lat0))
    out = [(0.0, 0.0)]
    left = step_m
    px = py = 0.0
    for p in run[1:]:
        x, y = (p[0] - lon0) * kx, (p[1] - lat0) * _M_PER_DEG_LAT
        d = math.hypot(x - px, y - py)
        while d >= left:
            t = left / d
            px += (x - px) * t
            py += (y - py) * t
            out.append((px, py))
            d -= left
            left = step_m
        left -= d
        px, py = x, y
    if math.hypot(px - out[-1][0], py - out[-1][1]) > step_m * 0.4:
        out.append((px, py))
    return [(lon0 + x / kx, lat0 + y / _M_PER_DEG_LAT) for x, y in out]


def recorded_parts(run: Sequence[Sequence[float]]) -> Iterator[Sequence[Sequence[float]]]:
    """``run`` cut where nothing was recorded for more than ``MAX_GAP_M``. The map
    draws a straight line there; an itinerary must not follow it."""
    start = 0
    for i, (a, b) in enumerate(itertools.pairwise(run), 1):
        kx = _M_PER_DEG_LAT * math.cos(math.radians(a[1]))
        if math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * _M_PER_DEG_LAT) > MAX_GAP_M:
            yield run[start:i]
            start = i
    yield run[start:]


# ── Temporary file between the two processes ─────────────────────────────────
# /tmp is the job's RAM: per run a header, then the zlib'd int32 differences
# between successive points in 1e-7 degree (~1 cm). About 4 bytes a point: some 30 MB
# for the 88 000 km of December 2026. The export fills most of that RAM: past the
# ceiling below, the file goes rather than the whole job.
MAX_RUNS_BYTES = 400 * 1024**2
_RUN_HEADER = struct.Struct("<IIBI")  # ride rank, contributor rank, group, bytes that follow
_UNITS_PER_DEG = 10_000_000


class NetworkRun(NamedTuple):
    ride: int
    contributor: int
    group: int
    points: list[Point]


class NetworkRunWriter:
    """Writes the runs of the export to the temporary file, BEST EFFORT: the
    heatmap must publish whatever happens here, so nothing ever raises. The first
    error is logged, the file is deleted, and later runs are ignored (the build
    then finds no file and publishes no network)."""

    def __init__(self, path: str) -> None:
        self._path = path
        self._file = None
        self._last_activity: object = None
        self._ride = -1
        self._bytes = 0
        self._contributors: dict[object, int] = {}
        try:
            self._file = open(path, "wb")  # noqa: SIM115 — closed by close() / _give_up()
        except OSError:
            self._give_up()

    def add(self, activity_id: object, user_id: object, sport: str, run: Sequence[Sequence[float]]) -> None:
        """``run``: the recorded points of a masked, gated sub-run. The runs of one activity
        must follow one another (``iter_masked_runs`` streams activity by activity)."""
        group = GROUP_OF_SPORT.get(sport)
        if self._file is None or group is None or len(run) < 2:
            return
        try:
            if activity_id != self._last_activity:
                self._last_activity = activity_id
                self._ride += 1
            contributor = self._contributors.setdefault(user_id, len(self._contributors))
            for part in recorded_parts(run):
                points = resample(part)
                if len(points) >= 2:
                    blob = _pack_points(points)
                    self._bytes += _RUN_HEADER.size + len(blob)
                    if self._bytes > MAX_RUNS_BYTES:
                        raise MemoryError(f"the runs file would exceed {MAX_RUNS_BYTES} bytes")
                    self._file.write(_RUN_HEADER.pack(self._ride, contributor, group, len(blob)) + blob)
        except Exception:  # noqa: BLE001 — see the class docstring
            self._give_up()

    def close(self) -> None:
        if self._file is not None:
            try:
                self._file.close()
            except OSError:  # the last buffered bytes did not fit
                self._give_up()
            self._file = None

    def __enter__(self) -> NetworkRunWriter:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _give_up(self) -> None:
        log.error("trace network: cannot write the runs file, no network for this build", exc_info=True)
        if self._file is not None:
            with contextlib.suppress(OSError):
                self._file.close()
            self._file = None
        with contextlib.suppress(OSError):
            os.unlink(self._path)


def _pack_points(points: list[Point]) -> bytes:
    lons = [round(p[0] * _UNITS_PER_DEG) for p in points]
    lats = [round(p[1] * _UNITS_PER_DEG) for p in points]
    deltas = array("i", (b - a for a, b in itertools.pairwise([0, *lons])))
    deltas.extend(b - a for a, b in itertools.pairwise([0, *lats]))
    return zlib.compress(deltas.tobytes(), 1)


def _unpack_points(blob: bytes) -> list[Point]:
    deltas = array("i")
    deltas.frombytes(zlib.decompress(blob))
    n = len(deltas) // 2
    lons, lats = itertools.accumulate(deltas[:n]), itertools.accumulate(deltas[n:])
    return [(lon / _UNITS_PER_DEG, lat / _UNITS_PER_DEG) for lon, lat in zip(lons, lats, strict=True)]


def read_runs(path: str) -> Iterator[NetworkRun]:
    """The runs of a ``NetworkRunWriter`` file, one at a time."""
    with open(path, "rb") as f:
        while header := f.read(_RUN_HEADER.size):
            ride, contributor, group, size = _RUN_HEADER.unpack(header)
            blob = f.read(size)
            if len(blob) != size:
                raise ValueError("truncated runs file")
            yield NetworkRun(ride, contributor, group, _unpack_points(blob))


# ── Fusion ───────────────────────────────────────────────────────────────────

class TraceNetwork:
    """The graph. Nodes are plain columns (``array``), not objects: a build holds
    millions of them.

    A point joins the closest node within ``MAX_LATERAL_M`` across and
    ``MAX_ALONG_M`` along whose axis is within 25° of its own; otherwise it opens
    a node. Crossing paths have different axes, hence different nodes: nothing
    links them until a ride turns from one to the other.
    """

    def __init__(self) -> None:
        # Metres, longitude scaled per latitude band: a frame for searching, continuous
        # inside a band only (see ``_band_scale``). The anchor is the point that opened
        # the node; the position is the anchor + the mean offset of its passes.
        self._anchor_x = array("d")
        self._anchor_y = array("d")
        self._offset_x = array("f")
        self._offset_y = array("f")
        self._samples = array("H")
        self._axis_x = array("f")
        self._axis_y = array("f")
        self._last_ride = array("i")
        # Where that ride was in its own course (steps), negative when against the axis.
        self._last_step = array("i")
        self._step = 0
        self._ride = -1
        # Per sport group: passes (at most one per ride) and distinct contributors.
        # The first contributor is a column, the others a set: nearly every node has one.
        self._passes = tuple(array("H") for _ in SPORT_GROUPS)
        self._first_contributor = tuple(array("i") for _ in SPORT_GROUPS)
        self._contributors: tuple[dict[int, set[int]], ...] = tuple({} for _ in SPORT_GROUPS)
        # Search grid: cell → last node opened there, then a chain through ``_next_in_cell``.
        self._cells: dict[int, int] = {}
        self._next_in_cell = array("i")
        # (lower node << 32 | higher node) → direction flags, lower → higher.
        self.links: dict[int, int] = {}
        self._band_scales: dict[int, float] = {}

    def __len__(self) -> int:
        return len(self._anchor_x)

    def add_run(self, run: NetworkRun) -> None:
        points = [self._project(lon, lat) for lon, lat in run.points]
        last = len(points) - 1
        flag_up, flag_down = (ON_FOOT, ON_FOOT) if run.group == RUNNING else (BIKE_FORWARD, BIKE_BACKWARD)
        links = self.links
        previous = -1
        if run.ride != self._ride:
            self._ride, self._step = run.ride, 0
        for i, (x, y, band) in enumerate(points):
            self._step += 1
            # Heading: from the previous point to the next one, within the band.
            before = points[i - 1] if i and points[i - 1][2] == band else points[i]
            after = points[i + 1] if i < last and points[i + 1][2] == band else points[i]
            ux, uy = after[0] - before[0], after[1] - before[1]
            length = math.hypot(ux, uy)
            if length < 1e-6:
                continue
            ux, uy = ux / length, uy / length
            node = self._node_for(x, y, band, ux, uy, previous)
            self._count_pass(node, run)
            along_axis = self._axis_x[node] * ux + self._axis_y[node] * uy > 0
            self._last_step[node] = self._step if along_axis else -self._step
            if previous >= 0 and previous != node:
                if previous < node:
                    key, flag = previous << 32 | node, flag_up
                else:
                    key, flag = node << 32 | previous, flag_down
                links[key] = links.get(key, 0) | flag
            previous = node

    def position(self, node: int) -> Point:
        """Mean position of the first passes over the node (lon, lat)."""
        band = math.floor(self._anchor_y[node] / _M_PER_DEG_LAT * _BANDS_PER_DEG)
        lon = (self._anchor_x[node] + self._offset_x[node]) / self._band_scale(band)
        return lon, (self._anchor_y[node] + self._offset_y[node]) / _M_PER_DEG_LAT

    def passes(self, node: int, group: int) -> int:
        """Distinct rides over the node."""
        return self._passes[group][node]

    def contributor_count(self, node: int, group: int) -> int:
        """Distinct contributors over the node, counted up to ``CONTRIBUTORS_COUNTED``."""
        if self._first_contributor[group][node] < 0:
            return 0
        several = self._contributors[group].get(node)
        return len(several) if several else 1

    def _band_scale(self, band: int) -> float:
        """Metres per degree of longitude in a 0.1° latitude band."""
        scale = self._band_scales.get(band)
        if scale is None:
            scale = _M_PER_DEG_LAT * math.cos(math.radians((band + 0.5) / _BANDS_PER_DEG))
            self._band_scales[band] = scale
        return scale

    def _project(self, lon: float, lat: float) -> tuple[float, float, int]:
        band = math.floor(lat * _BANDS_PER_DEG)
        return lon * self._band_scale(band), lat * _M_PER_DEG_LAT, band

    def _node_for(self, x: float, y: float, band: int, ux: float, uy: float, previous: int) -> int:
        """The node of a point of the current ride heading (ux, uy), after the node
        ``previous``: the best match, or a new one."""
        anchor_x, anchor_y, axis_x, axis_y = self._anchor_x, self._anchor_y, self._axis_x, self._axis_y
        cells, next_in_cell = self._cells, self._next_in_cell
        # Two bands have two longitude scales: near their boundary, the same x is a place
        # hundreds of metres (even km) away in the other band. The band's parity is part
        # of the key, so that a point never joins a node of the band next door.
        parity = band & 1
        rows = range(int((y - _REACH_M) // _CELL_M), int((y + _REACH_M) // _CELL_M) + 1)
        last_ride, last_step, links = self._last_ride, self._last_step, self.links
        soonest, latest = HAIRPIN_STEPS
        best = -1
        best_gap = math.inf
        for gx in range(int((x - _REACH_M) // _CELL_M), int((x + _REACH_M) // _CELL_M) + 1):
            column = (gx << 1 | parity) << 32
            for gy in rows:
                node = cells.get(column | (gy & 0xFFFFFFFF), -1)
                while node >= 0:
                    hx, hy = axis_x[node], axis_y[node]
                    turn = hx * ux + hy * uy
                    if abs(turn) >= MIN_AXIS_COS:
                        dx, dy = x - anchor_x[node], y - anchor_y[node]
                        along, lateral = abs(dx * hx + dy * hy), abs(dx * hy - dy * hx)
                        if along <= MAX_ALONG_M and lateral <= MAX_LATERAL_M:
                            gap = lateral + 0.5 * along
                            if previous >= 0 and (min(previous, node) << 32 | max(previous, node)) in links:
                                gap -= FOLLOW_BONUS_M
                            if last_ride[node] == self._ride:
                                step = last_step[node]
                                if (step > 0) != (turn > 0) and soonest <= self._step - abs(step) <= latest:
                                    gap = math.inf
                            if gap < best_gap:
                                best_gap, best = gap, node
                    node = next_in_cell[node]
        if best < 0:
            cell = (int(x // _CELL_M) << 1 | parity) << 32 | (int(y // _CELL_M) & 0xFFFFFFFF)
            return self._open_node(x, y, ux, uy, cell)
        if self._samples[best] < ANCHOR_SAMPLES:
            self._samples[best] += 1
            n = self._samples[best]
            self._offset_x[best] += (x - anchor_x[best] - self._offset_x[best]) / n
            self._offset_y[best] += (y - anchor_y[best] - self._offset_y[best]) / n
        return best

    def _open_node(self, x: float, y: float, ux: float, uy: float, cell: int) -> int:
        node = len(self._anchor_x)
        self._anchor_x.append(x)
        self._anchor_y.append(y)
        self._offset_x.append(0.0)
        self._offset_y.append(0.0)
        self._samples.append(1)
        self._axis_x.append(ux)
        self._axis_y.append(uy)
        self._last_ride.append(-1)
        self._last_step.append(0)
        for passes, first in zip(self._passes, self._first_contributor, strict=True):
            passes.append(0)
            first.append(-1)
        self._next_in_cell.append(self._cells.get(cell, -1))
        self._cells[cell] = node
        return node

    def _count_pass(self, node: int, run: NetworkRun) -> None:
        """One pass per ride, however many times it comes back."""
        if self._last_ride[node] == run.ride:
            return
        self._last_ride[node] = run.ride
        passes = self._passes[run.group]
        if passes[node] < _MAX_PASSES:
            passes[node] += 1
        first = self._first_contributor[run.group]
        if first[node] < 0:
            first[node] = run.contributor
        elif first[node] != run.contributor:
            several = self._contributors[run.group].setdefault(node, {first[node]})
            if len(several) < CONTRIBUTORS_COUNTED:
                several.add(run.contributor)
