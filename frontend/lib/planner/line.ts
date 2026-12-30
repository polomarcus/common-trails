import { computeDistance } from '@/lib/elevation';

/** [longitude, latitude], in degrees: the planner's `LngLat`. */
type LngLat = [number, number];

/** A place on the line, `distM` metres from its start. */
export interface Place {
  distM: number;
  lngLat: LngLat;
}

/** Metres from the start, per position of the line. */
export function cumulativeMetres(line: LngLat[]): number[] {
  let total = 0;
  return line.map((p, i) => {
    if (i > 0) total += computeDistance(line[i - 1][0], line[i - 1][1], p[0], p[1]);
    return total;
  });
}

/** Places every `step` metres from the start, plus the end; further apart when that makes more than `max`. */
export function evenPlaces(line: LngLat[], distances: number[], step: number, max: number): Place[] {
  const total = distances[distances.length - 1];
  const every = Math.max(step, total / (max - 1));
  const count = Math.max(1, Math.ceil(total / every - 1e-6));
  const places: Place[] = [];
  let i = 0;
  for (let k = 0; k <= count; k++) {
    const distM = k === count ? total : k * every;
    while (i < line.length - 2 && distances[i + 1] < distM) i++;
    places.push(between(line, distances, i, distM));
  }
  return places;
}

/**
 * The positions of the line themselves, cut into equal parts where they are more
 * than `far` metres apart, thinned where they are less than `near` apart.
 * Unlike `evenPlaces`, the places of a leg do not depend on what is drawn before
 * it: after an edit, the untouched legs find theirs in the cache.
 */
export function ownPlaces(line: LngLat[], distances: number[], near: number, far: number): Place[] {
  const last = line.length - 1;
  const places: Place[] = [{ distM: 0, lngLat: line[0] }];
  for (let i = 1; i <= last; i++) {
    const from = distances[i - 1];
    const parts = Math.ceil((distances[i] - from) / far - 1e-6);
    for (let k = 1; k < parts; k++) places.push(between(line, distances, i - 1, from + ((distances[i] - from) * k) / parts));
    if (i === last || distances[i] - places[places.length - 1].distM >= near) places.push({ distM: distances[i], lngLat: line[i] });
  }
  return places;
}

function between(line: LngLat[], distances: number[], i: number, distM: number): Place {
  const t = Math.max(0, Math.min(1, (distM - distances[i]) / (distances[i + 1] - distances[i] || 1)));
  const [a, b] = [line[i], line[i + 1]];
  return { distM, lngLat: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
}
