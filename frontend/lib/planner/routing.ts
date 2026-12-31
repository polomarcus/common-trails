import { findPath, nodesAround, type Graph } from '@/lib/planner/network-graph';
import { glue, part, reversedLeg, straightLeg, straightOn, type Leg, type LngLat } from '@/lib/planner/types';

/** A click this close to a trace means that trace. */
export const SNAP_M = 60;
/** How far a point may be from the first trace, tried in turn. */
const REACH_M = [SNAP_M, 150, 300, 600, 1200, 2500, 5000];
/** Traces almost as close as the nearest one are all possible starts. */
const REACH_SLACK_M = 40;
const REACH_SLACK = 0.2;
/** Off the traces for more than this share of the crow's way: straight there is simpler. */
const MAX_JOINS = 0.6;
/** A join longer than this is off the traces, and shown as such. */
const GAP_M = 30;
/** Two proposals share less than this. */
const MAX_SHARED = 0.7;
const MAX_DETOUR = 1.5;
/** Keeping off the paths of other bikes is worth this much longer, no more: they ride good roads too. */
const MAX_AVOIDING = 1.2;
const SAME_PATH_M = 60;
/** Effort of a path already used by an earlier proposal… */
const USED = 1.6;
/** …and of the way out, when closing a loop: a loop is not a way back. */
const WAY_OUT = 2.5;
/** What is already drawn is worth this much less effort, so that an edit stays local. */
const KEEP = 0.5;
const MATCH_M = 15;

type XY = [number, number];

const distance = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function lengthOf(line: XY[]): number {
  let metres = 0;
  for (let i = 1; i < line.length; i++) metres += distance(line[i - 1], line[i]);
  return metres;
}

/** Nodes a point can start from or arrive at, with the cost of joining them. */
function access(g: Graph, point: XY): Map<number, number> {
  for (const reach of REACH_M) {
    const around = nodesAround(g, point[0], point[1], reach);
    if (!around.length) continue;
    const nearest = around.reduce((least, [, metres]) => Math.min(least, metres), Infinity);
    return new Map(around.filter(([, metres]) => metres <= nearest + Math.max(REACH_SLACK_M, REACH_SLACK * nearest))
      .map(([node, metres]) => [node, 3 * metres]));
  }
  return new Map();
}

/** The nearest used path, the busiest one winning when they are side by side. */
export function snapToTrace(g: Graph, point: LngLat, reach = SNAP_M): LngLat | null {
  const [x, y] = g.toXY(point);
  let best: number | null = null;
  let bestScore = Infinity;
  for (const [node, metres] of nodesAround(g, x, y, reach)) {
    const score = metres * g.effort[node];
    if (score < bestScore) { bestScore = score; best = node; }
  }
  return best === null ? null : g.toLngLat(g.x[best], g.y[best]);
}

/** GPS noise makes the merged line shiver: average each point with its neighbours. */
function smooth(line: XY[]): XY[] {
  return line.map((p, i) => (i === 0 || i === line.length - 1 ? p : [
    (line[i - 1][0] + 2 * p[0] + line[i + 1][0]) / 4,
    (line[i - 1][1] + 2 * p[1] + line[i + 1][1]) / 4,
  ]));
}

const nodeLine = (g: Graph, path: number[]): XY[] => path.map((node) => [g.x[node], g.y[node]]);

/** The leg along `path`. A short join is absorbed: the point itself becomes the end of the line. */
function toLeg(g: Graph, start: LngLat, path: number[], end: LngLat): Leg {
  const nodes = nodeLine(g, path);
  const gapStart = distance(g.toXY(start), nodes[0]) > GAP_M;
  const gapEnd = distance(g.toXY(end), nodes[nodes.length - 1]) > GAP_M;
  const inner = smooth(nodes).map(([x, y]) => g.toLngLat(x, y)).slice(gapStart ? 0 : 1);
  if (!gapEnd) inner.pop();
  return { line: [start, ...inner, end], straight: false, off: [...(gapStart ? [0] : []), ...(gapEnd ? [inner.length] : [])] };
}

/** Marks the nodes within `reach` metres of a path. */
function nodesAlong(g: Graph, line: XY[], reach: number): Uint8Array {
  const along = new Uint8Array(g.size);
  for (const [x, y] of line) for (const [node] of nodesAround(g, x, y, reach)) along[node] = 1;
  return along;
}

/**
 * Up to `count` really different ways from `from` to `to`, the best first.
 * Empty when no trace links them. `avoid`: lines better left aside (the way
 * out, when closing a loop).
 */
export function proposeLegs(g: Graph, from: LngLat, to: LngLat, count: number, avoid: LngLat[][] = []): Leg[] {
  const a = g.toXY(from);
  const b = g.toXY(to);
  const sources = access(g, a);
  const targets = access(g, b);
  const crow = distance(a, b);
  // The ways out and in are often shared: only the middle has to differ.
  const freeEnds = Math.min(1500, 0.15 * crow);
  const penalty = new Float32Array(g.size).fill(1);
  const penalise = (along: Uint8Array, factor: number) => {
    for (let node = 0; node < g.size; node++) {
      if (!along[node]) continue;
      const here: XY = [g.x[node], g.y[node]];
      if (distance(here, a) > freeEnds && distance(here, b) > freeEnds) penalty[node] *= factor;
    }
  };
  for (const line of avoid) penalise(nodesAlong(g, line.map(g.toXY), SAME_PATH_M), WAY_OUT);

  const metresOf = (path: number[]) => lengthOf(nodeLine(g, path));
  const best = findPath(g, sources, targets, avoid.length ? penalty : undefined);
  const direct = best && findPath(g, sources, targets, penalty.map((factor, node) => factor / g.others[node]));
  // The one that keeps off them is still offered, however long.
  const ready = direct && metresOf(best) > MAX_AVOIDING * metresOf(direct) ? [direct, best] : [best];

  const found: { path: number[]; metres: number; along: Uint8Array }[] = [];
  for (let attempt = 0; attempt < count + 3 && found.length < count; attempt++) {
    const path = attempt < ready.length ? ready[attempt] : findPath(g, sources, targets, penalty);
    if (!path) break;
    const line = nodeLine(g, path);
    if (distance(a, line[0]) + distance(line[line.length - 1], b) > MAX_JOINS * crow) break;
    const metres = lengthOf(line);
    const along = nodesAlong(g, line, SAME_PATH_M);
    const shared = Math.max(0, ...found.map((other) => (
      path.reduce((sum, node) => sum + other.along[node], 0) / path.length)));
    // Too long is no reason to stop: a quieter way may be shorter.
    const tooLong = attempt >= ready.length && metres > MAX_DETOUR * found[0].metres;
    if (!tooLong && shared < MAX_SHARED) found.push({ path, metres, along });
    penalise(along, USED);
  }
  return found.map(({ path }) => toLeg(g, from, path, to));
}

/** Where a drawn line can be left or joined: node → [index in the line, cost to get there]. */
function alongLine(g: Graph, line: LngLat[]): Map<number, [number, number]> {
  const places = new Map<number, [number, number]>();
  let effort = 1; // of the path under the line: where it has no trace, that of the last one
  let cost = 0;
  let previous: XY | null = null;
  line.map(g.toXY).forEach((here, i) => {
    const around = nodesAround(g, here[0], here[1], MATCH_M);
    if (around.length) effort = g.effort[around.reduce((near, next) => (next[1] < near[1] ? next : near))[0]];
    if (previous) cost += KEEP * distance(previous, here) * effort;
    previous = here;
    for (const [node, metres] of around) {
      const total = cost + metres * g.effort[node];
      if (total < (places.get(node)?.[1] ?? Infinity)) places.set(node, [i, total]);
    }
  });
  return places;
}

const costs = (places: Map<number, [number, number]>) => new Map([...places].map(([node, [, cost]]) => [node, cost]));

/** Follows `leg` as far as it is worth it, then goes to `end`: straight if no trace leads there. */
function extend(g: Graph, leg: Leg, end: LngLat): Leg {
  const places = alongLine(g, leg.line);
  const path = findPath(g, costs(places), access(g, g.toXY(end)));
  if (!path) return straightOn(leg, end);
  const leaveAt = places.get(path[0])![0];
  return glue(part(leg, 0, leaveAt), toLeg(g, leg.line[leaveAt], path, end));
}

/** Goes from `start` to the drawn `leg`, and follows it to its end. Not `extend` on
 * the reversed leg: the search has to run in the direction of travel. */
function join(g: Graph, start: LngLat, leg: Leg): Leg {
  const places = alongLine(g, [...leg.line].reverse());
  const path = findPath(g, access(g, g.toXY(start)), costs(places));
  if (!path) return reversedLeg(straightOn(reversedLeg(leg), start));
  const joinAt = leg.line.length - 1 - places.get(path[path.length - 1])![0];
  return glue(toLeg(g, start, path, leg.line[joinAt]), part(leg, joinAt));
}

/** The leg before and the leg after a point, once the point has moved to `via`. */
export function moveBetween(g: Graph, before: Leg | null, after: Leg | null, via: LngLat): [Leg | null, Leg | null] {
  return [
    before && (before.straight ? straightLeg(before.line[0], via) : extend(g, before, via)),
    after && (after.straight ? straightLeg(via, after.line[after.line.length - 1]) : join(g, via, after)),
  ];
}

/** One leg instead of two that follow traces, once the point between them is gone. */
export function mergeLegs(g: Graph, before: Leg, after: Leg): Leg {
  const leaves = alongLine(g, before.line);
  const joins = alongLine(g, [...after.line].reverse());
  const path = findPath(g, costs(leaves), costs(joins));
  if (!path) return glue(before, after);
  const leaveAt = leaves.get(path[0])![0];
  const joinAt = after.line.length - 1 - joins.get(path[path.length - 1])![0];
  const middle = toLeg(g, before.line[leaveAt], path, after.line[joinAt]);
  return glue(glue(part(before, 0, leaveAt), middle), part(after, joinAt));
}
