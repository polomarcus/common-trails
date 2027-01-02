import { computeDistance } from '@/lib/elevation';

/** [longitude, latitude], in degrees. */
export type LngLat = [number, number];

/** Families of sports that share the same paths (see `SPORT_GROUP` in the build). */
export type PlannerSport = 'route' | 'offroad' | 'running';

/** Off-road, on which bike (see `sports.ts`). */
export type Bikes = 'gravel' | 'mtb' | 'both';

export const metresBetween = (a: LngLat, b: LngLat) => computeDistance(a[0], a[1], b[0], b[1]);

/** The way between two points of the plan. */
export interface Leg {
  line: LngLat[];
  /** One straight line, on purpose or because no trace links the two points. */
  straight: boolean;
  /** Segments that follow no trace. `i` goes from `line[i]` to `line[i + 1]`. */
  off: number[];
}

export const straightLeg = (from: LngLat, to: LngLat): Leg => ({ line: [from, to], straight: true, off: [0] });

/** The leg from its position number `from` to its position number `to`. */
export const part = (leg: Leg, from: number, to = leg.line.length - 1): Leg => ({
  line: leg.line.slice(from, to + 1),
  straight: leg.straight,
  off: leg.off.filter((i) => i >= from && i < to).map((i) => i - from),
});

/** One leg out of two that follow each other. */
export const glue = (a: Leg, b: Leg): Leg => ({
  line: [...a.line, ...b.line.slice(1)],
  straight: a.straight && b.straight,
  off: [...a.off, ...b.off.map((i) => i + a.line.length - 1)],
});

export const reversedLeg = (leg: Leg): Leg => ({
  ...leg,
  line: [...leg.line].reverse(),
  off: leg.off.map((i) => leg.line.length - 2 - i).reverse(),
});

/**
 * Follows a leg to its place nearest to `end`, then goes straight there.
 * `spare`: leaves it at least this many metres before its own end.
 */
export function straightOn(leg: Leg, end: LngLat, spare = 0): Leg {
  // Where the leg itself has left the traces, there is nothing to follow.
  let last = leg.line.length - 1;
  while (last > 0 && leg.off.includes(last - 1)) last--;
  let leaveAt = 0;
  let least = Infinity;
  let left = 0;
  for (let i = leg.line.length - 1; i >= 0; i--) {
    if (i < leg.line.length - 1) left += metresBetween(leg.line[i], leg.line[i + 1]);
    if (i > last || left < spare) continue;
    const metres = metresBetween(leg.line[i], end);
    if (metres < least) { least = metres; leaveAt = i; }
  }
  const straight = straightLeg(leg.line[leaveAt], end);
  return leaveAt ? glue(part(leg, 0, leaveAt), straight) : straight;
}
