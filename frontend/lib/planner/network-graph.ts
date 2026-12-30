import { SEEN_BACKWARD, SEEN_FORWARD, type NetworkTile } from '@/lib/planner/network-format';
import type { LngLat, PlannerSport } from '@/lib/planner/types';

// The rule of the planner: a proposed way only uses paths that someone already
// rode in this sport, and goes from one to another only where someone did.
// Nothing fills the holes: where nobody went, there is no answer (tuned and
// checked against rides kept aside).

interface SportRules {
  /** Cost of a path nobody rode in the direction asked for. */
  wrongWay: number;
  /** Same, when it is ridden often and always the other way: likely one-way. */
  oneWay: number;
  oneWayFrom: number;
  /** Extra cost of a path only ridden on a road bike (off-road only; 0 = refused). */
  roadOnly: number;
  /**
   * Extra cost of a path that the other bikes ride as much, then at least twice
   * as much: for a road bike it is likely a track, off-road it is likely tarmac.
   */
  othersToo: number;
  othersMore: number;
}

const RULES: Record<PlannerSport, SportRules> = {
  route: { wrongWay: 1.25, oneWay: 3, oneWayFrom: 6, roadOnly: 0, othersToo: 1.3, othersMore: 2 },
  offroad: { wrongWay: 1.1, oneWay: 2, oneWayFrom: 8, roadOnly: 1.5, othersToo: 1.15, othersMore: 1.3 },
  running: { wrongWay: 1, oneWay: 1, oneWayFrom: Infinity, roadOnly: 0, othersToo: 1, othersMore: 1 },
};

const M_PER_DEG = 111_195;
const CELL_M = 100;

export interface Graph {
  size: number;
  /** Metres east / north of the origin. */
  x: Float32Array;
  y: Float32Array;
  /** Passes on the node, capped per contributor. 0 = not usable in this sport. */
  passes: Float32Array;
  /** Cost of one metre there: 1 (busy) to 2 (one pass), times the factors of `SportRules`. */
  effort: Float32Array;
  /** The part of `effort` that only says "more the path of other bikes": 1 = nothing. */
  others: Float32Array;
  /** Links of node i: `target`/`cost` from `first[i]` to `first[i + 1]`. */
  first: Int32Array;
  target: Int32Array;
  cost: Float32Array;
  cells: Cells;
  toXY: (p: LngLat) => [number, number];
  toLngLat: (x: number, y: number) => LngLat;
}

/** Usable nodes by square of `CELL_M`: those of a square go from `first[i]` to `first[i + 1]`. */
interface Cells { minX: number; minY: number; columns: number; rows: number; first: Int32Array; nodes: Int32Array }

const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

/** Passes behind a level of the file (`level()` in the build). */
const PASSES_OF_LEVEL = Array.from({ length: 16 }, (_, level) => (level ? 2 ** ((level - 1) / 2) : 0));

export function buildGraph(tiles: NetworkTile[], z: number, extent: number, sport: PlannerSport): Graph {
  const rules = RULES[sport];
  const world = 2 ** z;
  const start = new Map<string, number>();
  let size = 0;
  for (const tile of tiles) {
    start.set(`${tile.x}/${tile.y}`, size);
    size += tile.px.length;
  }
  const midY = tiles.reduce((sum, t) => sum + t.y + 0.5, 0) / Math.max(1, tiles.length);
  const lat0 = latOf(midY / world);
  const lon0 = ((tiles[0]?.x ?? 0) / world) * 360 - 180;
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  const toXY = (p: LngLat): [number, number] => [(p[0] - lon0) * kx, (p[1] - lat0) * M_PER_DEG];
  const toLngLat = (x: number, y: number): LngLat => [x / kx + lon0, y / M_PER_DEG + lat0];

  const x = new Float32Array(size);
  const y = new Float32Array(size);
  const passes = new Float32Array(size);
  const effort = new Float32Array(size);
  const others = new Float32Array(size).fill(1);
  let node = 0;
  for (const tile of tiles) {
    for (let i = 0; i < tile.px.length; i++, node++) {
      x[node] = (((tile.x + (tile.px[i] + 0.5) / extent) / world) * 360 - 180 - lon0) * kx;
      y[node] = (latOf((tile.y + (tile.py[i] + 0.5) / extent) / world) - lat0) * M_PER_DEG;
      const road = PASSES_OF_LEVEL[tile.p1[i] & 15];
      const offroad = PASSES_OF_LEVEL[tile.p1[i] >> 4];
      const own = sport === 'route' ? road : sport === 'offroad' ? offroad : PASSES_OF_LEVEL[tile.p2[i]];
      const roadOnly = !own && road > 0 && rules.roadOnly > 0;
      const used = roadOnly ? road : own;
      if (!used) continue;
      passes[node] = used;
      const theirs = sport === 'route' ? offroad : road;
      if (!roadOnly && theirs >= own) others[node] = theirs >= 2 * own ? rules.othersMore : rules.othersToo;
      effort[node] = (1 + 1 / Math.sqrt(used)) * (roadOnly ? rules.roadOnly : others[node]);
    }
  }

  // Both ways for each link of the file: a whole region holds a million of them.
  const most = 2 * tiles.reduce((sum, tile) => sum + tile.from.length + tile.cross.length, 0);
  const from = new Int32Array(most);
  const to = new Int32Array(most);
  const costs = new Float32Array(most);
  let links = 0;
  const add = (a: number, b: number, cost: number) => { from[links] = a; to[links] = b; costs[links++] = cost; };
  const link = (a: number, b: number, flags: number) => {
    if (!effort[a] || !effort[b]) return;
    const metres = Math.max(1, Math.hypot(x[a] - x[b], y[a] - y[b])) * ((effort[a] + effort[b]) / 2);
    const busy = Math.min(passes[a], passes[b]) >= rules.oneWayFrom;
    const factor = (seen: number, seenOtherWay: number) => {
      if (seen || !seenOtherWay) return 1; // no bike at all: a runners' path, both ways
      return busy ? rules.oneWay : rules.wrongWay;
    };
    const forward = flags & SEEN_FORWARD;
    const backward = flags & SEEN_BACKWARD;
    add(a, b, metres * factor(forward, backward));
    add(b, a, metres * factor(backward, forward));
  };
  for (const tile of tiles) {
    const base = start.get(`${tile.x}/${tile.y}`)!;
    for (let i = 0; i < tile.from.length; i++) link(base + tile.from[i], base + tile.to[i], tile.flags[i]);
    for (const c of tile.cross) {
      const other = start.get(`${tile.x + c.dx}/${tile.y + c.dy}`);
      if (other !== undefined) link(base + c.from, other + c.to, c.flags);
    }
  }

  const first = new Int32Array(size + 1);
  for (let i = 0; i < links; i++) first[from[i] + 1]++;
  for (let i = 0; i < size; i++) first[i + 1] += first[i];
  const next = first.slice();
  const target = new Int32Array(links);
  const cost = new Float32Array(links);
  for (let i = 0; i < links; i++) {
    const slot = next[from[i]]++;
    target[slot] = to[i];
    cost[slot] = costs[i];
  }
  return { size, x, y, passes, effort, others, first, target, cost, cells: sortInCells(x, y, effort), toXY, toLngLat };
}

function sortInCells(x: Float32Array, y: Float32Array, effort: Float32Array): Cells {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < x.length; i++) {
    if (!effort[i]) continue;
    minX = Math.min(minX, x[i]); maxX = Math.max(maxX, x[i]);
    minY = Math.min(minY, y[i]); maxY = Math.max(maxY, y[i]);
  }
  if (minX === Infinity) return { minX: 0, minY: 0, columns: 0, rows: 0, first: new Int32Array(1), nodes: new Int32Array(0) };
  const columns = Math.floor((maxX - minX) / CELL_M) + 1;
  const rows = Math.floor((maxY - minY) / CELL_M) + 1;
  const cellOf = (i: number) => Math.floor((y[i] - minY) / CELL_M) * columns + Math.floor((x[i] - minX) / CELL_M);
  const first = new Int32Array(columns * rows + 1);
  for (let i = 0; i < x.length; i++) if (effort[i]) first[cellOf(i) + 1]++;
  for (let cell = 0; cell < columns * rows; cell++) first[cell + 1] += first[cell];
  const nodes = new Int32Array(first[columns * rows]);
  const next = first.slice();
  for (let i = 0; i < x.length; i++) if (effort[i]) nodes[next[cellOf(i)]++] = i;
  return { minX, minY, columns, rows, first, nodes };
}

/** Usable nodes within `reach` metres of a position, with their distance. */
export function nodesAround(g: Graph, x: number, y: number, reach: number): [number, number][] {
  const { minX, minY, columns, rows, first, nodes } = g.cells;
  const found: [number, number][] = [];
  const cell = (metres: number, count: number) => Math.max(0, Math.min(count, Math.floor(metres / CELL_M)));
  const [fromX, toX] = [cell(x - reach - minX, columns), cell(x + reach - minX + CELL_M, columns)];
  const [fromY, toY] = [cell(y - reach - minY, rows), cell(y + reach - minY + CELL_M, rows)];
  for (let row = fromY; row < toY; row++) {
    for (let i = first[row * columns + fromX]; i < first[row * columns + Math.max(fromX, toX)]; i++) {
      const node = nodes[i];
      const metres = Math.hypot(g.x[node] - x, g.y[node] - y);
      if (metres <= reach) found.push([node, metres]);
    }
  }
  return found;
}

/** Smallest-first queue of (cost, node), on typed arrays: this is the hot loop. */
class Heap {
  private keys = new Float64Array(4096);
  private values = new Int32Array(4096);
  size = 0;

  get lowest(): number { return this.keys[0]; }

  push(key: number, value: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2); keys.set(this.keys); this.keys = keys;
      const values = new Int32Array(this.size * 2); values.set(this.values); this.values = values;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.keys[i] = this.keys[parent];
      this.values[i] = this.values[parent];
      i = parent;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }

  pop(): number {
    const top = this.values[0];
    const key = this.keys[--this.size];
    const value = this.values[this.size];
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && this.keys[child + 1] < this.keys[child]) child++;
      if (this.keys[child] >= key) break;
      this.keys[i] = this.keys[child];
      this.values[i] = this.values[child];
      i = child;
    }
    this.keys[i] = key;
    this.values[i] = value;
    return top;
  }
}

/**
 * Cheapest way from any of `sources` to any of `targets` (node → cost to enter
 * or leave there). `penalty` multiplies the cost around a node.
 */
export function findPath(
  g: Graph, sources: Map<number, number>, targets: Map<number, number>, penalty?: Float32Array,
): number[] | null {
  if (!sources.size || !targets.size) return null;
  // Straight distance to the targets' centre, minus their spread: never too high.
  let tx = 0;
  let ty = 0;
  for (const node of targets.keys()) { tx += g.x[node] / targets.size; ty += g.y[node] / targets.size; }
  let spread = 0;
  for (const node of targets.keys()) spread = Math.max(spread, Math.hypot(g.x[node] - tx, g.y[node] - ty));
  const remaining = (node: number) => Math.max(0, Math.hypot(g.x[node] - tx, g.y[node] - ty) - spread);

  const best = new Float64Array(g.size).fill(Infinity);
  const previous = new Int32Array(g.size).fill(-1);
  const done = new Uint8Array(g.size);
  const heap = new Heap();
  for (const [node, cost] of sources) {
    if (cost < best[node]) { best[node] = cost; heap.push(cost + remaining(node), node); }
  }
  let end = -1;
  let endCost = Infinity;
  while (heap.size && heap.lowest < endCost) {
    const node = heap.pop();
    if (done[node]) continue;
    done[node] = 1;
    const leave = targets.get(node);
    if (leave !== undefined && best[node] + leave < endCost) { endCost = best[node] + leave; end = node; }
    for (let i = g.first[node]; i < g.first[node + 1]; i++) {
      const other = g.target[i];
      if (done[other]) continue;
      const cost = best[node] + g.cost[i] * (penalty ? (penalty[node] + penalty[other]) / 2 : 1);
      if (cost < best[other]) {
        best[other] = cost;
        previous[other] = node;
        heap.push(cost + remaining(other), other);
      }
    }
  }
  if (end < 0) return null;
  const path = [end];
  while (previous[path[path.length - 1]] >= 0) path.push(previous[path[path.length - 1]]);
  return path.reverse();
}
