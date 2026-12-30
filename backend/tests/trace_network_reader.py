"""Reader of the published trace network, for the tests.

Written from the format's description, WITHOUT importing the writer: a slip in the
writer must not be read back as correct. The browser has its own reader.
"""
from __future__ import annotations

import gzip
import json
import math
import struct
from collections import deque
from dataclasses import dataclass

BIKE, FOOT = 1 | 2, 4

NodeId = tuple[int, int, int]  # tile x, tile y, rank in the tile


@dataclass(frozen=True)
class Node:
    lon: float
    lat: float
    route: int
    offroad: int
    running: int
    axis: int


@dataclass(frozen=True)
class Link:
    a: NodeId
    b: NodeId
    flags: int  # 1 = ridden a → b, 2 = ridden b → a, 4 = on foot


@dataclass(frozen=True)
class DecodedNetwork:
    index: dict
    nodes: dict[NodeId, Node]
    links: list[Link]

    def near(self, lon: float, lat: float, radius_m: float) -> set[NodeId]:
        return {i for i, n in self.nodes.items() if metres((n.lon, n.lat), (lon, lat)) <= radius_m}

    def length_m(self, link: Link) -> float:
        a, b = self.nodes[link.a], self.nodes[link.b]
        return metres((a.lon, a.lat), (b.lon, b.lat))

    def distance_m(self, start: set[NodeId], end: set[NodeId], *, flags: int = BIKE | FOOT,
                   oneway: bool = False) -> float | None:
        """Shortest way along the links carrying one of ``flags`` (``oneway``:
        only in a direction somebody rode), or None when there is none."""
        steps: dict[NodeId, list[tuple[NodeId, float]]] = {}
        for link in self.links:
            if not link.flags & flags:
                continue
            length = self.length_m(link)
            if not oneway or link.flags & 1:
                steps.setdefault(link.a, []).append((link.b, length))
            if not oneway or link.flags & 2:
                steps.setdefault(link.b, []).append((link.a, length))
        best = dict.fromkeys(start, 0.0)
        queue = deque(start)
        while queue:  # Bellman-Ford with a queue: small graphs only
            node = queue.popleft()
            for other, length in steps.get(node, ()):
                if best[node] + length < best.get(other, math.inf) - 1e-9:
                    best[other] = best[node] + length
                    queue.append(other)
        return min((best[n] for n in end if n in best), default=None)


def metres(a: tuple[float, float], b: tuple[float, float]) -> float:
    kx = 111_195 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 111_195)


def read_network(data: bytes) -> DecodedNetwork:
    assert data[:4] == b"CTRN"
    (index_size,) = struct.unpack_from("<I", data, 4)
    index = json.loads(data[8:8 + index_size])
    assert {k: index[k] for k in ("v", "z", "extent", "groups")} == {
        "v": 1, "z": 11, "extent": 16384, "groups": ["route", "offroad", "running"]}
    nodes: dict[NodeId, Node] = {}
    links: list[Link] = []
    end = 8 + index_size
    for name, (offset, size) in index["tiles"].items():
        x, y = map(int, name.split("/"))
        assert 8 + index_size + offset == end, "tiles follow one another"
        end += size
        _read_tile(gzip.decompress(data[end - size:end]), x, y, nodes, links)
    assert end == len(data)
    assert all(link.a in nodes and link.b in nodes for link in links)
    return DecodedNetwork(index, nodes, links)


def _read_tile(raw: bytes, x: int, y: int, nodes: dict[NodeId, Node], links: list[Link]) -> None:
    n, inner, cross = struct.unpack_from("<III", raw)
    at = 12
    px = struct.unpack_from(f"<{n}H", raw, at)
    py = struct.unpack_from(f"<{n}H", raw, at + 2 * n)
    p1, p2 = raw[at + 4 * n:at + 5 * n], raw[at + 5 * n:at + 6 * n]
    at += 6 * n
    for i in range(n):
        lon = (x + (px[i] + 0.5) / 16384) / 2048 * 360 - 180
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + (py[i] + 0.5) / 16384) / 2048))))
        nodes[x, y, i] = Node(lon, lat, route=p1[i] & 15, offroad=p1[i] >> 4, running=p2[i] & 15, axis=p2[i] >> 4)

    def varint() -> int:
        nonlocal at
        value = shift = 0
        while True:
            byte = raw[at]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value

    pairs = []
    u = 0
    for _ in range(inner):
        u += varint()
        v = u + varint()
        pairs.append((u, v))
    assert pairs == sorted(set(pairs)) and all(u < v for u, v in pairs)
    links += [Link((x, y, u), (x, y, v), flags) for (u, v), flags in zip(pairs, raw[at:at + inner], strict=True)]
    at += inner
    for _ in range(cross):
        u, dx, dy, v, flags = struct.unpack_from("<IbbIB", raw, at)
        links.append(Link((x, y, u), (x + dx, y + dy, v), flags))
        at += 11
    assert at == len(raw)
