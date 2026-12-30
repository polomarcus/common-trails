import { findPath, nodesAround, type Graph } from '@/lib/planner/network-graph';
import { straightLeg, type Leg, type LngLat } from '@/lib/planner/types';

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

function toLeg(g: Graph, start: XY, line: XY[], end: XY): Leg {
  const gapStart = distance(start, line[0]) > GAP_M;
  const gapEnd = distance(end, line[line.length - 1]) > GAP_M;
  const inner = smooth(line);
  // A short join is absorbed: the point itself becomes the end of the line.
  const points = [start, ...(gapStart ? inner : inner.slice(1)), ...[end]];
  if (!gapEnd && points.length > 2) points.splice(points.length - 2, 1);
  return { line: points.map(([x, y]) => g.toLngLat(x, y)), straight: false, gapStart, gapEnd };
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

  const found: { path: number[]; metres: number; along: Uint8Array }[] = [];
  for (let attempt = 0; attempt < count + 3 && found.length < count; attempt++) {
    const path = findPath(g, sources, targets, attempt || avoid.length ? penalty : undefined);
    if (!path) break;
    const line = nodeLine(g, path);
    if (distance(a, line[0]) + distance(line[line.length - 1], b) > MAX_JOINS * crow) break;
    const metres = lengthOf(line);
    if (found.length && metres > MAX_DETOUR * found[0].metres) break;
    const along = nodesAlong(g, line, SAME_PATH_M);
    const shared = Math.max(0, ...found.map((other) => (
      path.reduce((sum, node) => sum + other.along[node], 0) / path.length)));
    if (shared < MAX_SHARED) found.push({ path, metres, along });
    penalise(along, USED);
  }
  return found.map(({ path }) => toLeg(g, a, nodeLine(g, path), b));
}

/** Where a drawn line can be left or joined: node → [index in the line, cost to get there]. */
function alongLine(g: Graph, line: XY[]): Map<number, [number, number]> {
  const places = new Map<number, [number, number]>();
  let metres = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) metres += distance(line[i - 1], line[i]);
    for (const [node, off] of nodesAround(g, line[i][0], line[i][1], MATCH_M)) {
      const cost = (KEEP * metres + off) * g.effort[node];
      const known = places.get(node);
      if (!known || cost < known[1]) places.set(node, [i, cost]);
    }
  }
  return places;
}

const costs = (places: Map<number, [number, number]>) => new Map([...places].map(([node, [, cost]]) => [node, cost]));

/** Follows `leg` as far as it is worth it, then goes to `end`. */
function extend(g: Graph, leg: Leg, end: LngLat): Leg {
  const line = leg.line.map(g.toXY);
  const goal = g.toXY(end);
  const places = alongLine(g, line);
  const path = findPath(g, costs(places), access(g, goal));
  if (!path) {
    // No trace there: keep the drawn line up to its nearest point, then go straight.
    let nearest = 0;
    line.forEach((p, i) => { if (distance(p, goal) < distance(line[nearest], goal)) nearest = i; });
    if (nearest === 0) return straightLeg(leg.line[0], end);
    return { line: [...leg.line.slice(0, nearest + 1), end], straight: false, gapStart: leg.gapStart, gapEnd: true };
  }
  const leaveAt = places.get(path[0])![0];
  const tail = toLeg(g, line[leaveAt], nodeLine(g, path), goal);
  return {
    line: [...leg.line.slice(0, leaveAt), ...tail.line],
    straight: false,
    gapStart: leaveAt > 0 ? leg.gapStart : tail.gapStart,
    gapEnd: tail.gapEnd,
  };
}

export const reversedLeg = (leg: Leg): Leg => (
  { line: [...leg.line].reverse(), straight: leg.straight, gapStart: leg.gapEnd, gapEnd: leg.gapStart }
);

/** The leg before and the leg after a point, once the point has moved to `via`. */
export function moveBetween(g: Graph, before: Leg | null, after: Leg | null, via: LngLat): [Leg | null, Leg | null] {
  return [
    before && (before.straight ? straightLeg(before.line[0], via) : extend(g, before, via)),
    after && (after.straight ? straightLeg(via, after.line[after.line.length - 1]) : join(g, via, after)),
  ];
}

/** Goes from `start` to the drawn `leg`, and follows it to its end. Not `extend` on
 * the reversed leg: the search has to run in the direction of travel. */
function join(g: Graph, start: LngLat, leg: Leg): Leg {
  const backwards = [...leg.line].reverse().map(g.toXY);
  const from = g.toXY(start);
  const places = alongLine(g, backwards);
  const path = findPath(g, access(g, from), costs(places));
  if (!path) return reversedLeg(extend(g, reversedLeg(leg), start));
  const joinAt = leg.line.length - 1 - places.get(path[path.length - 1])![0];
  const head = toLeg(g, from, nodeLine(g, path), g.toXY(leg.line[joinAt]));
  return {
    line: [...head.line, ...leg.line.slice(joinAt + 1)],
    straight: false,
    gapStart: head.gapStart,
    gapEnd: joinAt < leg.line.length - 1 ? leg.gapEnd : head.gapEnd,
  };
}

/** One leg instead of two, once the point between them is gone. */
export function mergeLegs(g: Graph, before: Leg, after: Leg): Leg {
  const from = before.line[0];
  const to = after.line[after.line.length - 1];
  if (before.straight && after.straight) return straightLeg(from, to);
  if (before.straight || after.straight) return proposeLegs(g, from, to, 1)[0] ?? straightLeg(from, to);
  const head = before.line.map(g.toXY);
  const tailBackwards = [...after.line].reverse().map(g.toXY);
  const leaves = alongLine(g, head);
  const joins = alongLine(g, tailBackwards);
  const path = findPath(g, costs(leaves), costs(joins));
  if (!path) return { ...before, line: [...before.line, ...after.line.slice(1)], gapEnd: after.gapEnd };
  const leaveAt = leaves.get(path[0])![0];
  const joinAt = after.line.length - 1 - joins.get(path[path.length - 1])![0];
  const middle = smooth(nodeLine(g, path)).map(([x, y]) => g.toLngLat(x, y));
  return {
    line: [...before.line.slice(0, leaveAt), ...(leaveAt === 0 ? [from] : []), ...middle,
      ...(joinAt === after.line.length - 1 ? [to] : []), ...after.line.slice(joinAt + 1)],
    straight: false,
    gapStart: before.gapStart,
    gapEnd: after.gapEnd,
  };
}
