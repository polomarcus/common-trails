"""Published format of the trace network: one immutable file, read by HTTP ranges.

The browser reads the index once, then only the tiles around an itinerary. All
integers are little-endian.

* ``CTRN``, length of the index (u32), index (compact JSON)::

    {"v":1,"z":11,"extent":16384,"groups":["route","offroad","running"],"tiles":{"x/y":[offset,length]}}

  then the tiles, each an independent gzip member. ``offset`` counts from the end
  of the index.
* One tile, inflated: ``n`` nodes, ``ne`` links inside the tile, ``nc`` links to a
  neighbour tile (3 × u32), then

  - ``px[n]``, ``py[n]`` (u16): position in the Web Mercator z11 tile, over 16384;
  - ``p1[n]`` (u8) = route level | offroad level << 4;
  - ``p2[n]`` (u8) = running level | axis << 4 (0-180° in 16 sectors, east = 0);
  - ``ne`` pairs of varints (u − previous u, v − u), u < v, sorted; ``ef[ne]`` (u8);
  - ``nc`` × (u u32, dx i8, dy i8, v u32, flags u8): v is in the tile (x+dx, y+dy).

* Level: 0 = never travelled in this sport, else ``min(15, 1 + floor(2·log2(eff)))``
  with ``eff = min(passes, contributors × cap)``.
* Flags: 1 = ridden from u to v, 2 = ridden from v to u, 4 = travelled on foot.

Nothing in it identifies a ride or a person: counts per node, rounded to a level.
A change here changes ``FORMAT_VERSION`` and the browser's reader.
"""
from __future__ import annotations

import gzip
import json
import math
import struct
from array import array
from dataclasses import dataclass

from app.services.raw_trace_display import _effective_pass
from app.services.trace_network import (
    BIKE_BACKWARD,
    BIKE_FORWARD,
    OFFROAD,
    ON_FOOT,
    ROUTE,
    RUNNING,
    SPORT_GROUPS,
    TraceNetwork,
)

MAGIC = b"CTRN"
FORMAT_VERSION = 1
TILE_ZOOM = 11
TILE_EXTENT = 16_384
MAX_LEVEL = 15
AXIS_SECTORS = 16

_HIDDEN = -1
_COUNTS = struct.Struct("<III")
_CROSS_LINK = struct.Struct("<IbbIB")

Tile = tuple[int, int]
CrossLink = tuple[int, int, int, int, int]  # u, dx, dy, v, flags


@dataclass(frozen=True)
class NetworkFileStats:
    nodes: int
    links: int
    tiles: int
    size_bytes: int
    largest_tile_bytes: int


def popularity_level(passes: int, contributors: int, passes_per_contributor: int) -> int:
    eff = _effective_pass(passes, contributors, passes_per_contributor)
    return 0 if eff <= 0 else min(MAX_LEVEL, 1 + int(2 * math.log2(eff) + 1e-9))


def write_network(network: TraceNetwork, path: str, *, passes_per_contributor: int,
                  min_contributors: int) -> NetworkFileStats:
    """Write ``network`` to ``path``. ``min_contributors`` is the map's
    ``HEATMAP_MIN_USERS``: a node with fewer distinct contributors in a sport is
    not travelled in that sport, and is left out when no sport remains."""
    nodes = _place_nodes(network, passes_per_contributor, min_contributors)
    inner, cross = _sort_links(network, nodes)

    index: dict[str, tuple[int, int]] = {}
    blobs: list[bytes] = []
    offset = 0
    for tile_id in sorted(range(len(nodes.tiles)), key=nodes.tiles.__getitem__):
        payload = _tile_payload(nodes, tile_id, inner[tile_id], cross[tile_id])
        blob = gzip.compress(payload, 9, mtime=0)
        x, y = nodes.tiles[tile_id]
        index[f"{x}/{y}"] = (offset, len(blob))
        offset += len(blob)
        blobs.append(blob)

    head = json.dumps({"v": FORMAT_VERSION, "z": TILE_ZOOM, "extent": TILE_EXTENT,
                       "groups": SPORT_GROUPS, "tiles": index}, separators=(",", ":")).encode()
    with open(path, "wb") as f:
        f.write(MAGIC + struct.pack("<I", len(head)) + head)
        f.writelines(blobs)
    return NetworkFileStats(
        nodes=sum(len(members) for members in nodes.members),
        links=sum(map(len, inner)) + sum(map(len, cross)),
        tiles=len(blobs),
        size_bytes=len(MAGIC) + 4 + len(head) + offset,
        largest_tile_bytes=max(map(len, blobs), default=0),
    )


class _PlacedNodes:
    """Published values of every node (columns, by node number) and the nodes of
    every tile, in the order of the file."""

    def __init__(self, count: int) -> None:
        self.px = array("H", bytes(2 * count))
        self.py = array("H", bytes(2 * count))
        self.p1 = bytearray(count)
        self.p2 = bytearray(count)
        self.tile_of = array("i", [_HIDDEN]) * count  # index in ``tiles``
        self.rank = array("I", bytes(4 * count))  # position in its tile
        self.tiles: list[Tile] = []
        self.members: list[array[int]] = []


def _place_nodes(network: TraceNetwork, passes_per_contributor: int, min_contributors: int) -> _PlacedNodes:
    placed = _PlacedNodes(len(network))
    tile_ids: dict[Tile, int] = {}
    side = 1 << TILE_ZOOM
    for node in range(len(network)):
        route, offroad, running = (
            _level(network, node, group, passes_per_contributor, min_contributors)
            for group in (ROUTE, OFFROAD, RUNNING)
        )
        if not (route or offroad or running):
            continue
        lon, lat = network.position(node)
        x = (lon + 180) / 360 * side
        y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * side
        tile = int(x), int(y)
        axis = int(network.axis_deg(node) / (180 / AXIS_SECTORS) + 0.5) % AXIS_SECTORS
        placed.px[node] = int((x - tile[0]) * TILE_EXTENT)
        placed.py[node] = int((y - tile[1]) * TILE_EXTENT)
        placed.p1[node] = route | offroad << 4
        placed.p2[node] = running | axis << 4
        tile_id = tile_ids.setdefault(tile, len(tile_ids))
        if tile_id == len(placed.tiles):
            placed.tiles.append(tile)
            placed.members.append(array("I"))
        placed.tile_of[node] = tile_id
        placed.members[tile_id].append(node)

    px, py, p1, p2 = placed.px, placed.py, placed.p1, placed.p2
    for tile_id, members in enumerate(placed.members):
        # Neighbours on the ground are neighbours in the file: it compresses better.
        ordered = array("I", sorted(members, key=lambda j: (py[j] >> 7, px[j] >> 7, px[j], py[j], p1[j], p2[j])))
        placed.members[tile_id] = ordered
        for rank, node in enumerate(ordered):
            placed.rank[node] = rank
    return placed


def _level(network: TraceNetwork, node: int, group: int, passes_per_contributor: int, min_contributors: int) -> int:
    contributors = network.contributor_count(node, group)
    if contributors < max(1, min_contributors):
        return 0
    return popularity_level(network.passes(node, group), contributors, passes_per_contributor)


def _sort_links(network: TraceNetwork, nodes: _PlacedNodes) -> tuple[list[array[int]], list[list[CrossLink]]]:
    """Links per tile: inside it (packed ``u << 35 | v << 3 | flags``, so that a
    sort of integers orders them) and to a neighbour, held by the lower tile."""
    inner = [array("Q") for _ in nodes.tiles]
    cross: list[list[CrossLink]] = [[] for _ in nodes.tiles]
    for key, flags in network.links.items():
        a, b = key >> 32, key & 0xFFFFFFFF
        tile_a, tile_b = nodes.tile_of[a], nodes.tile_of[b]
        if tile_a == _HIDDEN or tile_b == _HIDDEN:
            continue
        u, v = nodes.rank[a], nodes.rank[b]
        if tile_a == tile_b:
            if u > v:
                u, v, flags = v, u, _reversed(flags)
            inner[tile_a].append(u << 35 | v << 3 | flags)
            continue
        if nodes.tiles[tile_a] > nodes.tiles[tile_b]:
            tile_a, tile_b, u, v, flags = tile_b, tile_a, v, u, _reversed(flags)
        (ax, ay), (bx, by) = nodes.tiles[tile_a], nodes.tiles[tile_b]
        cross[tile_a].append((u, bx - ax, by - ay, v, flags))
    return inner, cross


def _reversed(flags: int) -> int:
    """The same link read from its other end."""
    return (flags & ON_FOOT
            | (BIKE_BACKWARD if flags & BIKE_FORWARD else 0)
            | (BIKE_FORWARD if flags & BIKE_BACKWARD else 0))


def _tile_payload(nodes: _PlacedNodes, tile_id: int, inner: array[int], cross: list[CrossLink]) -> bytes:
    members = nodes.members[tile_id]
    n = len(members)
    out = bytearray(_COUNTS.pack(n, len(inner), len(cross)))
    out += struct.pack(f"<{n}H", *(nodes.px[j] for j in members))
    out += struct.pack(f"<{n}H", *(nodes.py[j] for j in members))
    out += bytes(nodes.p1[j] for j in members)
    out += bytes(nodes.p2[j] for j in members)
    links = sorted(inner)
    previous = 0
    for link in links:
        u, v = link >> 35, link >> 3 & 0xFFFFFFFF
        _append_varint(out, u - previous)
        _append_varint(out, v - u)
        previous = u
    out += bytes(link & 7 for link in links)
    for link in sorted(cross):
        out += _CROSS_LINK.pack(*link)
    return bytes(out)


def _append_varint(out: bytearray, value: int) -> None:
    """LEB128: 7 bits a byte, low bits first."""
    while value > 127:
        out.append(value & 127 | 128)
        value >>= 7
    out.append(value)
