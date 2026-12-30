import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Structure } from '@/lib/planner/elevation';
import { cumulativeMetres, evenPlaces } from '@/lib/planner/line';
import { fetchWithin, RecentMap, RetryLater, SharedQueue, type SharedJob } from '@/lib/planner/shared-queue';

/**
 * What a drawn line runs on: each stretch is matched to a way of OpenStreetMap,
 * read in the vector tiles that already draw some of the site's maps.
 */
const TILES_INDEX = 'https://tiles.openfreemap.org/planet';

/** [longitude, latitude], in degrees: the planner's `LngLat`. */
type LngLat = [number, number];

/**
 * paved: tarmac, concrete, paving stones. unpaved: gravel, earth, sand…
 * trail: a track or a path whose surface nobody recorded.
 * unknown: no way of the map close enough, its tile is missing, or it is a
 * small road, a cycleway or a footway whose surface nobody recorded.
 */
export type SurfaceKind = 'paved' | 'unpaved' | 'trail' | 'unknown';

/** A stretch of one kind, in metres from the start of the line. */
export interface SurfaceSegment {
  kind: SurfaceKind;
  fromM: number;
  toM: number;
}

export interface SurfaceResult {
  /** Share of the length per kind: whole numbers that add up to 100. */
  pct: Record<SurfaceKind, number>;
  /** Consecutive stretches covering the whole line. */
  segments: SurfaceSegment[];
  /** Bridges and tunnels, for `withStructures`. */
  structures: Structure[];
}

export interface SurfaceOptions {
  signal?: AbortSignal;
}

/** The only zoom with every path, and the last one there is. */
const ZOOM = 14;
/** Each stretch of 20 m is matched as a whole: its middle, and its direction. */
const STRETCH_M = 20;
const MAX_STRETCHES = 15_000;
const TIMEOUT_MS = 12_000;

// How well a way explains a stretch, the lower the better. A trace is some 8 m
// off its path, and a way is less likely the more it points elsewhere.
const OFFSET_M = 8;
const TURN_DEG = 25;
/** Crossing at a right angle costs this much, no more: a hairpin has no clear direction. */
const TURN_MAX = 6;
/** No way at all: as likely as a parallel one 20 m away. */
const NO_WAY = (20 / OFFSET_M) ** 2;
const REACH_M = 20;
/** Moving from one kind of way to another. Keeps a crossed road, or a parallel one, out. */
const CHANGE = 4;

/** Lines of one tile, in tile units. */
interface Way {
  kind: SurfaceKind;
  structure: Structure['kind'] | null;
  points: Float64Array;
  /** minX, minY, maxX, maxY */
  box: [number, number, number, number];
}
interface Tile { extent: number; ways: Way[] }

/** Null when no tile at all could be read (or aborted). Never throws. */
export async function fetchSurface(line: LngLat[], { signal }: SurfaceOptions = {}): Promise<SurfaceResult | null> {
  try {
    const distances = cumulativeMetres(line);
    if (!(distances[distances.length - 1] > 0)) return null;
    const stretches = cutStretches(line, distances);
    const tiles = new Map<string, Tile | null>();
    await Promise.all([...new Set(stretches.map((s) => s.tile))].map(async (id) => {
      try {
        tiles.set(id, await loadTile(id, signal));
      } catch {
        tiles.set(id, null); // that stretch stays unknown, the next call tries again
      }
    }));
    if (signal?.aborted || [...tiles.values()].every((tile) => !tile)) return null;
    return summarise(stretches, likeliestWays(stretches.map((s) => waysAround(s, tiles.get(s.tile) ?? null))));
  } catch {
    return null;
  }
}

// ── The line ─────────────────────────────────────────────────────────────────

interface Stretch {
  fromM: number;
  toM: number;
  tile: string;
  /** Middle in the tile, 0 to 1 on each axis, and direction. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Size of the tile on the ground. */
  tileM: number;
}

const EARTH_M = 40_075_016.686;

function toWorld([lon, lat]: LngLat): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const n = 2 ** ZOOM;
  return [n * (lon / 360 + 0.5), n * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI))];
}

function cutStretches(line: LngLat[], distances: number[]): Stretch[] {
  const places = evenPlaces(line, distances, STRETCH_M, MAX_STRETCHES);
  const world = places.map((p) => toWorld(p.lngLat));
  return places.slice(1).map((end, i) => {
    const [a, b] = [world[i], world[i + 1]];
    const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return {
      fromM: places[i].distM,
      toM: end.distM,
      tile: `${ZOOM}/${Math.floor(x)}/${Math.floor(y)}`,
      x: x - Math.floor(x),
      y: y - Math.floor(y),
      dx: b[0] - a[0],
      dy: b[1] - a[1],
      tileM: (EARTH_M * Math.cos((end.lngLat[1] * Math.PI) / 180)) / 2 ** ZOOM,
    };
  });
}

// ── Which way is it on? ──────────────────────────────────────────────────────

interface Candidate { kind: SurfaceKind; structure: Way['structure']; cost: number }

/** The best way of each sort near the middle of the stretch, and « none ». */
function waysAround(stretch: Stretch, tile: Tile | null): Candidate[] {
  const best = new Map<string, Candidate>([['none', { kind: 'unknown', structure: null, cost: tile ? NO_WAY : 0 }]]);
  if (!tile) return [...best.values()];
  const metre = tile.extent / stretch.tileM;
  const [x, y, reach] = [stretch.x * tile.extent, stretch.y * tile.extent, REACH_M * metre];
  const heading = Math.atan2(stretch.dy, stretch.dx);
  for (const way of tile.ways) {
    if (x < way.box[0] - reach || y < way.box[1] - reach || x > way.box[2] + reach || y > way.box[3] + reach) continue;
    const p = way.points;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const [dx, dy] = [p[i + 2] - p[i], p[i + 3] - p[i + 1]];
      const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / (dx * dx + dy * dy || 1)));
      const off = Math.hypot(x - p[i] - dx * t, y - p[i + 1] - dy * t) / metre;
      if (off > REACH_M) continue;
      // Either way round: 0 = parallel, 90 = across.
      const turn = (Math.abs(Math.asin(Math.sin(Math.atan2(dy, dx) - heading))) * 180) / Math.PI;
      const cost = (off / OFFSET_M) ** 2 + Math.min((turn / TURN_DEG) ** 2, TURN_MAX);
      const sort = `${way.kind} ${way.structure}`;
      if (cost < (best.get(sort)?.cost ?? NO_WAY)) best.set(sort, { kind: way.kind, structure: way.structure, cost });
    }
  }
  return [...best.values()];
}

/** The cheapest way through all the stretches, changes included (Viterbi). */
function likeliestWays(options: Candidate[][]): Candidate[] {
  const steps: { total: number; from: number }[][] = [];
  options.forEach((candidates, i) => {
    const before = steps[i - 1];
    steps.push(candidates.map((candidate) => {
      if (!before) return { total: candidate.cost, from: -1 };
      let [total, from] = [Infinity, -1];
      options[i - 1].forEach((previous, j) => {
        const same = previous.kind === candidate.kind && previous.structure === candidate.structure;
        const sum = before[j].total + (same ? 0 : CHANGE);
        if (sum < total) [total, from] = [sum, j];
      });
      return { total: total + candidate.cost, from };
    }));
  });
  const last = steps[steps.length - 1];
  let k = last.reduce((best, step, j) => (step.total < last[best].total ? j : best), 0);
  const chosen: Candidate[] = [];
  for (let i = options.length - 1; i >= 0; i--) {
    chosen.push(options[i][k]);
    k = steps[i][k].from;
  }
  return chosen.reverse();
}

function summarise(stretches: Stretch[], chosen: Candidate[]): SurfaceResult {
  const segments: SurfaceSegment[] = [];
  const structures: Structure[] = [];
  const metres: Record<SurfaceKind, number> = { paved: 0, unpaved: 0, trail: 0, unknown: 0 };
  stretches.forEach(({ fromM, toM }, i) => {
    const { kind, structure } = chosen[i];
    metres[kind] += toM - fromM;
    const segment = segments[segments.length - 1];
    if (segment?.kind === kind) segment.toM = toM;
    else segments.push({ kind, fromM, toM });
    if (!structure) return;
    const open = structures[structures.length - 1];
    if (open?.kind === structure && open.toM === fromM) open.toM = toM;
    else structures.push({ kind: structure, fromM, toM });
  });
  return { pct: wholePercents(metres), segments, structures };
}

/** Rounded so that they add up to 100: the largest remainders get the missing points. */
function wholePercents(metres: Record<SurfaceKind, number>): Record<SurfaceKind, number> {
  const kinds = Object.keys(metres) as SurfaceKind[];
  const total = kinds.reduce((sum, kind) => sum + metres[kind], 0);
  const exact = kinds.map((kind) => (metres[kind] / total) * 100);
  const pct = exact.map(Math.floor);
  const order = kinds.map((_, i) => i).sort((a, b) => exact[b] - pct[b] - (exact[a] - pct[a]));
  const left = 100 - pct.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < left; i++) pct[order[i]]++;
  return Object.fromEntries(kinds.map((kind, i) => [kind, pct[i]])) as Record<SurfaceKind, number>;
}

// ── The tiles ────────────────────────────────────────────────────────────────

const queue = new SharedQueue(6);
/** A tile covers under 2 km: 300 of them hold the longest day out and its variants. */
const tileCache = new RecentMap<string, Tile>(300);
const pendingTiles = new Map<string, SharedJob<Tile>>();
/** The address of the tiles holds the date they were built: only the index knows it. */
let index: { template: string; until: number } | null = null;
let pendingIndex: SharedJob<string> | null = null;
const INDEX_FOR_MS = 60 * 60 * 1000;

async function loadTile(id: string, signal?: AbortSignal): Promise<Tile> {
  const known = tileCache.get(id);
  if (known) return known;
  const template = await tileTemplate(signal);
  let job = pendingTiles.get(id);
  if (!job) {
    const [z, x, y] = id.split('/');
    job = queue.add(async () => {
      const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      const tile = await fetchWithin(TIMEOUT_MS, url, {}, async (response) => {
        if (!response.ok) throw response.status >= 500 ? new RetryLater(500) : new Error(`tile: ${response.status}`);
        return readTile(await response.arrayBuffer());
      });
      tileCache.set(id, tile);
      return tile;
    }, () => { pendingTiles.delete(id); });
    pendingTiles.set(id, job);
  }
  return job.wait(signal);
}

async function tileTemplate(signal?: AbortSignal): Promise<string> {
  if (index && Date.now() < index.until) return index.template;
  pendingIndex ??= queue.add(() => fetchWithin(TIMEOUT_MS, TILES_INDEX, {}, async (response) => {
    if (!response.ok) throw new Error(`tiles: ${response.status}`);
    const template = ((await response.json()) as { tiles?: string[] }).tiles?.[0];
    if (!template) throw new Error('tiles: no address');
    index = { template, until: Date.now() + INDEX_FOR_MS };
    return template;
  }), () => { pendingIndex = null; });
  return pendingIndex.wait(signal);
}

/** Only the ways one can ride or walk on, with what they are made of. */
export function readTile(bytes: ArrayBuffer): Tile {
  const layer = new VectorTile(new PbfReader(new Uint8Array(bytes))).layers.transportation;
  const ways: Way[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer.feature(i);
    const kind = feature.type === 2 ? wayKind(feature.properties) : null;
    if (!kind) continue;
    const { brunnel } = feature.properties;
    const structure = brunnel === 'bridge' || brunnel === 'tunnel' ? brunnel : null;
    for (const part of feature.loadGeometry()) {
      const points = new Float64Array(part.flatMap((p) => [p.x, p.y]));
      const [xs, ys] = [part.map((p) => p.x), part.map((p) => p.y)];
      ways.push({ kind, structure, points, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    }
  }
  return { extent: layer?.extent ?? 4096, ways };
}

const ROADS = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'busway', 'raceway',
]);

/**
 * The recorded surface, which most tracks and paths are without. Otherwise only
 * what the sort of way makes sure of, checked on 250 tiles of the Hérault and
 * the Gard where the surface is recorded: roads are paved 99 % of the time,
 * tracks and paths unpaved 4 times out of 5. Service roads, cycleways and
 * footways are mostly paved, but not enough to promise it to a road bike.
 * Null: not a way for a rider or a walker (railway, ferry, road being built).
 */
export function wayKind(properties: Record<string, unknown>): SurfaceKind | null {
  const { class: sort, subclass, surface, mtb_scale: mtbScale } = properties;
  const isRoad = ROADS.has(sort as string);
  if (!isRoad && sort !== 'service' && sort !== 'track' && sort !== 'path') return null;
  if (surface === 'paved' || surface === 'unpaved') return surface;
  if (isRoad || subclass === 'pedestrian') return 'paved';
  // Rated for mountain bikes: even the easiest grade is gravel or packed earth.
  if (mtbScale !== undefined && mtbScale !== '') return 'unpaved';
  return sort === 'track' || subclass === 'path' || subclass === 'bridleway' ? 'trail' : 'unknown';
}
