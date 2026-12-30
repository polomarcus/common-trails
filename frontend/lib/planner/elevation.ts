import { computeDPlus } from '@/lib/elevation';
import { cumulativeMetres, evenPlaces, ownPlaces, type Place } from '@/lib/planner/line';
import { fetchWithin, RecentMap, RetryLater, SharedQueue, type SharedJob } from '@/lib/planner/shared-queue';

/**
 * Altitudes and climbing of a drawn line, from the IGN altimetry service
 * (RGE ALTI, France only, no key, any origin allowed).
 *
 * What the service allows, read in its documentation and measured on it
 * (https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/calcul-altimetrique/):
 *  - 5 requests per second per IP, then a 429 for about 5 seconds;
 *  - 5 000 points per request, GET or POST. We POST: a whole route does not fit
 *    in an address, and addresses end up in logs;
 *  - « -99999 » for a place it does not cover (abroad, open sea).
 *
 * `elevation.json` and not `elevationLine.json`: the latter spreads its own
 * points evenly over the line, so its answers do not match the ones asked for.
 */
const ENDPOINT = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';

/** [longitude, latitude], in degrees: the planner's `LngLat`. */
type LngLat = [number, number];

/** A bridge or a tunnel on the line, in metres from its start. */
export interface Structure {
  kind: 'bridge' | 'tunnel';
  fromM: number;
  toM: number;
}

export interface ElevationSample {
  /** Metres from the start of the line. */
  distM: number;
  lngLat: LngLat;
  /** Altitude in metres, null when unknown (never 0 by default). */
  ele: number | null;
}

export interface ElevationResult {
  /** One altitude per position of the line given, null when unknown. */
  elevations: (number | null)[];
  /** Climbing and descending in metres, smoothed. */
  ascentM: number;
  descentM: number;
  minM: number;
  maxM: number;
  /** False when part of the line has no altitude: the climbing is then a minimum. */
  complete: boolean;
  /** The regularly spaced points behind the figures, for a profile. */
  samples: ElevationSample[];
}

export interface ElevationOptions {
  signal?: AbortSignal;
}

/** Spacing of the profile. The places asked are the line's own, 10 to 25 m apart. */
const STEP_M = 25;
const NEAR_M = 10;
/** Beyond 300 km the places are spread out instead of multiplied. */
const MAX_PLACES = 12_000;
/**
 * Places and metres per request. Somewhere between 20 and 30 km of line in one
 * request, the service silently answers from a coarser grid (up to 38 m off).
 */
const CHUNK_PLACES = 600;
const CHUNK_M = 15_000;
/** What « Retry-After » says on a 429; the browser is not allowed to read it. */
const RATE_LIMIT_PAUSE_MS = 5_000;
const TIMEOUT_MS = 12_000;

/**
 * A line drawn a few metres beside the real path reads the bank, not the path:
 * raw, the flat towpath of the Canal du Midi climbs over 100 m in 24 km. So the
 * altitudes are averaged over 125 m, and only climbs of 5 m or more count.
 */
const SMOOTHING_M = 125;
const REVERSAL_M = 5;
/** Unknown stretches this short (a harbour, a missing cell) are filled from both sides. */
const MAX_GAP_M = 200;
/** Lower than any ground in France: the service's « unknown ». */
const NO_DATA_BELOW_M = -500;

/** 4 requests per second: one below the limit, which a whole IP shares. */
const queue = new SharedQueue(4, 250);
/** Altitude per place asked. A null is a place the service does not cover. */
const cache = new RecentMap<string, number | null>(60_000);
/** Places being asked, and the request each one is in. */
const pending = new Map<string, SharedJob<Map<string, number | null>>>();

type Ground = Place & { ground: number | null };
/** What `withStructures` starts again from: ground before smoothing, and metres per position. */
const origins = new WeakMap<ElevationResult, { ground: Ground[]; distances: number[] }>();

/** Null when the altitudes cannot be had (service down, abroad, aborted). Never throws. */
export async function fetchElevation(line: LngLat[], { signal }: ElevationOptions = {}): Promise<ElevationResult | null> {
  try {
    const distances = cumulativeMetres(line);
    const total = distances[distances.length - 1];
    if (!(total > 0)) return null;
    const far = Math.max(STEP_M, total / MAX_PLACES);
    const places = ownPlaces(line, distances, Math.max(NEAR_M, far - (STEP_M - NEAR_M)), far);
    const altitudes = await loadAltitudes(places.map((p) => keyOf(p.lngLat)), Math.min(CHUNK_PLACES, Math.floor(CHUNK_M / far)), signal);
    const known = fillShortGaps(places.map((p, i) => ({ ...p, ground: altitudes[i] })));
    const even = evenPlaces(line, distances, STEP_M, MAX_PLACES);
    const ground = altitudesAt(even.map((p) => p.distM), known);
    return summarise(even.map((p, i) => ({ ...p, ground: ground[i] })), distances);
  } catch {
    return null;
  }
}

/**
 * The same result with the way kept level across bridges and through tunnels:
 * the service gives the bottom of the valley and the top of the hill. Without
 * it, an old railway line turned into a greenway climbs like a mountain road.
 */
export function withStructures(result: ElevationResult, structures: Structure[]): ElevationResult {
  const origin = origins.get(result);
  if (!origin || !structures.length) return result;
  const samples = origin.ground.map((s) => ({ ...s }));
  for (const { fromM, toM } of structures) {
    // One step further on each side: the ground already falls away at the abutment.
    const from = samples.findIndex((s) => s.distM >= fromM - STEP_M) - 1;
    const to = samples.findIndex((s) => s.distM > toM + STEP_M);
    // A line that starts or ends on the bridge has only one side to go by.
    const a = samples[from] ?? samples[to];
    const b = samples[to] ?? samples[from];
    if (!a || !b || a.ground === null || b.ground === null) continue;
    for (let i = Math.max(from + 1, 0); i < (to < 0 ? samples.length : to); i++) {
      const t = a === b ? 0 : (samples[i].distM - a.distM) / (b.distM - a.distM);
      samples[i].ground = a.ground + (b.ground - a.ground) * t;
    }
  }
  return summarise(samples, origin.distances) ?? result;
}

/** Null when no altitude at all is known. */
function summarise(ground: Ground[], distances: number[]): ElevationResult | null {
  const step = ground[ground.length - 1].distM / (ground.length - 1);
  const half = Math.max(1, Math.round(SMOOTHING_M / 2 / step));
  const smooth: (number | null)[] = ground.map(() => null);
  let [ascentM, descentM, minM, maxM] = [0, 0, Infinity, -Infinity];
  for (const [from, to] of knownRuns(ground)) {
    const run = smoothRun(ground.slice(from, to).map((p) => p.ground as number), half);
    const [up, down] = computeDPlus(run, REVERSAL_M);
    ascentM += up;
    descentM += down;
    run.forEach((value, i) => {
      smooth[from + i] = value;
      minM = Math.min(minM, value);
      maxM = Math.max(maxM, value);
    });
  }
  if (minM === Infinity) return null;
  const result: ElevationResult = {
    elevations: altitudesAt(distances, ground.map((p, i) => ({ ...p, ground: smooth[i] }))),
    ascentM: Math.round(ascentM),
    descentM: Math.round(descentM),
    minM: Math.round(minM),
    maxM: Math.round(maxM),
    complete: smooth.every((value) => value !== null),
    samples: ground.map(({ distM, lngLat }, i) => ({ distM, lngLat, ele: round(smooth[i]) })),
  };
  origins.set(result, { ground, distances });
  return result;
}

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** Straight between the two sides of a short unknown stretch; long ones stay unknown. */
function fillShortGaps(places: Ground[]): Ground[] {
  let known = -1;
  for (let i = 0; i < places.length; i++) {
    const after = places[i];
    if (after.ground === null) continue;
    const before = places[known];
    if (before && after.distM - before.distM <= MAX_GAP_M) {
      const slope = (after.ground - before.ground!) / (after.distM - before.distM || 1);
      for (let j = known + 1; j < i; j++) places[j].ground = before.ground! + slope * (places[j].distM - before.distM);
    }
    known = i;
  }
  return places;
}

/** [start, end[ of each stretch without a hole. */
function knownRuns(places: Ground[]): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= places.length; i++) {
    const known = i < places.length && places[i].ground !== null;
    if (known && start < 0) start = i;
    if (!known && start >= 0) { runs.push([start, i]); start = -1; }
  }
  return runs;
}

/** Moving average, narrower near the ends so that the first and last altitudes stay true. */
function smoothRun(values: number[], half: number): number[] {
  return values.map((_, i) => {
    const reach = Math.min(half, i, values.length - 1 - i);
    let sum = 0;
    for (let j = i - reach; j <= i + reach; j++) sum += values[j];
    return sum / (2 * reach + 1);
  });
}

/** Altitudes at growing distances, read between the places. */
function altitudesAt(distances: number[], places: Ground[]): (number | null)[] {
  let i = 0;
  return distances.map((dist) => {
    while (i < places.length - 2 && places[i + 1].distM < dist) i++;
    const [a, b] = [places[i], places[i + 1]];
    const t = Math.max(0, Math.min(1, (dist - a.distM) / (b.distM - a.distM || 1)));
    // Beside a hole, the known side only speaks for itself.
    if (a.ground === null || b.ground === null) return round(t < 0.5 ? a.ground : b.ground);
    return round(a.ground + (b.ground - a.ground) * t);
  });
}

// ── The service ──────────────────────────────────────────────────────────────

/** 1 m: finer than the 5 m grid of the ground. */
const keyOf = ([lon, lat]: LngLat) => `${lon.toFixed(5)},${lat.toFixed(5)}`;

/** One altitude per place. Throws when a request fails: the others stay in the cache for the next try. */
async function loadAltitudes(keys: string[], chunkSize: number, signal?: AbortSignal): Promise<(number | null)[]> {
  // Copied now: a long line could push its own first places out of the cache.
  const found = new Map<string, number | null>();
  const jobs = new Set<SharedJob<Map<string, number | null>>>();
  const missing = new Set<string>();
  for (const key of keys) {
    const altitude = cache.get(key);
    if (altitude !== undefined) { found.set(key, altitude); continue; }
    const job = pending.get(key);
    if (job) jobs.add(job);
    else missing.add(key);
  }
  const toAsk = [...missing];
  for (let i = 0; i < toAsk.length; i += chunkSize) jobs.add(askLater(toAsk.slice(i, i + chunkSize)));
  await Promise.all([...jobs].map(async (job) => {
    for (const [key, altitude] of await job.wait(signal)) found.set(key, altitude);
  }));
  return keys.map((key) => found.get(key) ?? null);
}

function askLater(keys: string[]): SharedJob<Map<string, number | null>> {
  const job = queue.add(async () => {
    const answer = await ask(keys);
    answer.forEach((altitude, key) => cache.set(key, altitude));
    return answer;
  }, () => keys.forEach((key) => pending.delete(key)));
  keys.forEach((key) => pending.set(key, job));
  return job;
}

function ask(keys: string[]): Promise<Map<string, number | null>> {
  const places = keys.map((key) => key.split(','));
  const body = JSON.stringify({
    lon: places.map((p) => p[0]).join('|'),
    lat: places.map((p) => p[1]).join('|'),
    resource: 'ign_rge_alti_wld',
    delimiter: '|',
    zonly: 'true',
  });
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body };
  return fetchWithin(TIMEOUT_MS, ENDPOINT, init, async (response) => {
    if (response.status === 429) throw new RetryLater(RATE_LIMIT_PAUSE_MS);
    if (response.status >= 500) throw new RetryLater(0);
    const { elevations } = (await response.json()) as { elevations?: unknown };
    if (!response.ok || !Array.isArray(elevations) || elevations.length !== keys.length) throw new Error('altimetry: unexpected answer');
    return new Map(keys.map((key, i) => {
      const z: unknown = elevations[i];
      return [key, typeof z === 'number' && Number.isFinite(z) && z > NO_DATA_BELOW_M ? z : null];
    }));
  });
}
