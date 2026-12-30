import { gzipSync } from 'node:zlib';
import { SEEN_BACKWARD, SEEN_FORWARD, type NetworkTile } from '@/lib/planner/network-format';
import type { LngLat } from '@/lib/planner/types';

// An invented trace network, drawn in metres from the centre of one tile.

export const Z = 11;
export const EXTENT = 16384;
const [X, Y] = [1060, 740];
const WORLD = 2 ** Z;
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const LON = ((X + 0.5) / WORLD) * 360 - 180;
const LAT = latOf((Y + 0.5) / WORLD);
const K = 111_195;

/** Metres east and north of the centre → position. */
export const at = (east: number, north: number): LngLat => [
  LON + east / (K * Math.cos((LAT * Math.PI) / 180)), LAT + north / K];
export const metresOf = ([lon, lat]: LngLat): [number, number] => [
  (lon - LON) * K * Math.cos((LAT * Math.PI) / 180), (lat - LAT) * K];

export interface Way {
  /** Corners, in metres. */
  through: [number, number][];
  /** Popularity level (0–15) by sport. */
  route?: number;
  offroad?: number;
  running?: number;
  /** Only ridden in the direction of `through`. */
  oneWay?: boolean;
  /** Shares no node with the ways it crosses. */
  bridge?: boolean;
}

/** Nodes every 20 m; two ways passing at the same place share the node there. */
export function networkTile(ways: Way[]): NetworkTile {
  const nodes: { east: number; north: number; p1: number; p2: number }[] = [];
  const known = new Map<string, number>();
  const links: [number, number, number][] = [];
  ways.forEach((way, index) => {
    let previous = -1;
    for (let i = 1; i < way.through.length; i++) {
      const [a, b] = [way.through[i - 1], way.through[i]];
      const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20));
      const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      const axis = Math.round((((angle % 180) + 180) % 180) / 11.25) % 16;
      for (let step = i === 1 ? 0 : 1; step <= steps; step++) {
        const [east, north] = [a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps];
        const key = `${Math.round(east)}/${Math.round(north)}${way.bridge ? `/${index}` : ''}`;
        let node = known.get(key);
        if (node === undefined) {
          node = nodes.push({
            east, north,
            p1: (way.route ?? 0) | ((way.offroad ?? 0) << 4),
            p2: (way.running ?? 0) | (axis << 4),
          }) - 1;
          known.set(key, node);
        }
        if (previous >= 0) links.push([previous, node, SEEN_FORWARD | (way.oneWay ? 0 : SEEN_BACKWARD)]);
        previous = node;
      }
    }
  });
  const pixel = ([lon, lat]: LngLat): [number, number] => [
    Math.round((((lon + 180) / 360) * WORLD - X) * EXTENT - 0.5),
    Math.round((((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * WORLD - Y) * EXTENT - 0.5),
  ];
  const pixels = nodes.map((n) => pixel(at(n.east, n.north)));
  return {
    x: X, y: Y,
    px: Uint16Array.from(pixels, (p) => p[0]),
    py: Uint16Array.from(pixels, (p) => p[1]),
    p1: Uint8Array.from(nodes, (n) => n.p1),
    p2: Uint8Array.from(nodes, (n) => n.p2),
    from: Uint32Array.from(links, (l) => l[0]),
    to: Uint32Array.from(links, (l) => l[1]),
    flags: Uint8Array.from(links, (l) => l[2]),
    cross: [],
  };
}

/** The tile as the build writes it. */
function encodeTile(tile: NetworkTile): Uint8Array {
  const order = Array.from(tile.from, (_, i) => i).sort((a, b) => tile.from[a] - tile.from[b]);
  const pairs = order.map((i) => (tile.from[i] <= tile.to[i]
    ? [tile.from[i], tile.to[i], tile.flags[i]]
    : [tile.to[i], tile.from[i], ((tile.flags[i] & 1) << 1) | ((tile.flags[i] & 2) >> 1) | (tile.flags[i] & 4)]))
    .sort((a, b) => a[0] - b[0]);
  const bytes: number[] = [];
  const u32 = (n: number) => bytes.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
  const varint = (n: number) => { while (n > 127) { bytes.push((n & 127) | 128); n >>= 7; } bytes.push(n); };
  u32(tile.px.length); u32(pairs.length); u32(0);
  for (const column of [tile.px, tile.py]) for (const v of column) bytes.push(v & 255, v >> 8);
  bytes.push(...tile.p1, ...tile.p2);
  let previous = 0;
  for (const [a, b] of pairs) { varint(a - previous); varint(b - a); previous = a; }
  bytes.push(...pairs.map((p) => p[2]));
  return Uint8Array.from(bytes);
}

/** A whole network file holding one tile. */
export function networkFile(ways: Way[]): Uint8Array {
  const tile = networkTile(ways);
  const data = gzipSync(encodeTile(tile));
  const index = new TextEncoder().encode(JSON.stringify({
    v: 1, z: Z, extent: EXTENT, groups: ['route', 'offroad', 'running'], tiles: { [`${tile.x}/${tile.y}`]: [0, data.length] },
  }));
  const file = new Uint8Array(8 + index.length + data.length);
  file.set(new TextEncoder().encode('CTRN'));
  new DataView(file.buffer).setUint32(4, index.length, true);
  file.set(index, 8);
  file.set(data, 8 + index.length);
  return file;
}
