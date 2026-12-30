/**
 * What a drawn line runs on. The tiles are written here from invented ways, in
 * the same format as the real ones, and the lines are invented too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PbfWriter } from 'pbf';

type LngLat = [number, number];
interface TestWay { line: LngLat[]; tags: Record<string, string | number> }

const LON_PER_M = 1 / (111_195 * Math.cos((43.6 * Math.PI) / 180));
const LAT_PER_M = 1 / 111_195;
/** A place `x` metres east and `y` metres north of the middle of a tile. */
const at = (x: number, y = 0): LngLat => [3.5046 + x * LON_PER_M, 43.6045 + y * LAT_PER_M];
const between = (from: number, to: number, y = 0): LngLat[] => {
  const points: LngLat[] = [];
  for (let x = from; x < to; x += 20) points.push(at(x, y));
  return [...points, at(to, y)];
};

const EXTENT = 4096;
function writeTile(ways: TestWay[], tileX: number, tileY: number): Uint8Array {
  const n = 2 ** 14;
  const project = ([lon, lat]: LngLat) => {
    const sin = Math.sin((lat * Math.PI) / 180);
    const y = n * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI));
    return [Math.round((n * (lon / 360 + 0.5) - tileX) * EXTENT), Math.round((y - tileY) * EXTENT)];
  };
  const keys: string[] = [];
  const values: (string | number)[] = [];
  const indexIn = <T>(list: T[], item: T) => (list.includes(item) ? list.indexOf(item) : list.push(item) - 1);
  const zigzag = (v: number) => (v << 1) ^ (v >> 31);
  const pbf = new PbfWriter();
  pbf.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, 'transportation');
    for (const way of ways) {
      const tags = Object.entries(way.tags).flatMap(([k, v]) => [indexIn(keys, k), indexIn(values, v)]);
      let [px, py] = [0, 0];
      const geometry = way.line.flatMap((place, i) => {
        const [x, y] = project(place);
        const move = [zigzag(x - px), zigzag(y - py)];
        [px, py] = [x, y];
        if (i === 0) return [9, ...move]; // move to, once
        return i === 1 ? [((way.line.length - 1) << 3) | 2, ...move] : move; // line to, n times
      });
      layer.writeMessage(2, (__, feature) => {
        feature.writePackedVarint(2, tags);
        feature.writeVarintField(3, 2);
        feature.writePackedVarint(4, geometry);
      }, null);
    }
    keys.forEach((key) => layer.writeStringField(3, key));
    values.forEach((value) => layer.writeMessage(4, (__, v) => {
      if (typeof value === 'string') v.writeStringField(1, value);
      else v.writeVarintField(5, value);
    }, null));
    layer.writeVarintField(5, EXTENT);
  }, null);
  return pbf.finish();
}

let ways: TestWay[];
/** Answers instead of the tile, by its « x/y ». */
let instead: (id: string) => Response | Promise<Response> | null;
let asked: string[];

const load = () => import('@/lib/planner/surface');

beforeEach(() => {
  vi.resetModules();
  ways = [];
  instead = () => null;
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/planet')) {
      return new Response(JSON.stringify({ tiles: ['https://tiles.test/20260101/{z}/{x}/{y}.pbf'] }));
    }
    const [x, y] = url.match(/14\/(\d+)\/(\d+)\.pbf$/)!.slice(1);
    asked.push(`${x}/${y}`);
    return (await instead(`${x}/${y}`)) ?? new Response(writeTile(ways, Number(x), Number(y)) as BodyInit);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const ROAD = { class: 'secondary' };
const PATH = { class: 'path', subclass: 'path' };

describe('fetchSurface', () => {
  it('cuts the line where the way changes', async () => {
    ways = [
      { line: [at(-400), at(0)], tags: { class: 'minor', surface: 'paved' } },
      { line: [at(0), at(300)], tags: { class: 'track', surface: 'unpaved' } },
      { line: [at(300), at(400)], tags: PATH },
    ];
    const result = (await (await load()).fetchSurface(between(-400, 400)))!;
    expect(result.segments.map((s) => s.kind)).toEqual(['paved', 'unpaved', 'trail']);
    expect(result.segments[0].toM).toBeCloseTo(400, -2);
    expect(result.segments[2].toM).toBeCloseTo(800, -1);
    expect(result.pct.paved + result.pct.unpaved + result.pct.trail).toBe(100);
    expect(Math.abs(result.pct.paved - 50)).toBeLessThanOrEqual(3);
    expect(result.structures).toEqual([]);
  });

  it('stays on its way when another one crosses it', async () => {
    ways = [
      { line: [at(-400), at(400)], tags: { class: 'track', surface: 'unpaved' } },
      { line: [at(0, -300), at(0, 300)], tags: ROAD },
    ];
    expect((await (await load()).fetchSurface(between(-400, 400)))!.pct.unpaved).toBe(100);
  });

  it('takes the nearer of two parallel ways, even drawn a few metres off', async () => {
    ways = [
      { line: [at(-400), at(400)], tags: { class: 'track', surface: 'unpaved' } },
      { line: [at(-400, 18), at(400, 18)], tags: ROAD },
    ];
    expect((await (await load()).fetchSurface(between(-400, 400, 4)))!.pct.unpaved).toBe(100);
  });

  it('says unknown where the map has no way', async () => {
    ways = [{ line: [at(-400), at(0)], tags: ROAD }];
    const result = (await (await load()).fetchSurface(between(-400, 400)))!;
    expect(result.segments.map((s) => s.kind)).toEqual(['paved', 'unknown']);
    expect(Math.abs(result.pct.unknown - 50)).toBeLessThanOrEqual(3);
  });

  it('finds the bridges and the tunnels', async () => {
    ways = [
      { line: [at(-400), at(-100)], tags: PATH },
      { line: [at(-100), at(100)], tags: { ...PATH, brunnel: 'bridge' } },
      { line: [at(100), at(400)], tags: PATH },
    ];
    const { structures, segments } = (await (await load()).fetchSurface(between(-400, 400)))!;
    expect(structures).toHaveLength(1);
    expect(structures[0].kind).toBe('bridge');
    expect(structures[0].fromM).toBeCloseTo(300, -2);
    expect(structures[0].toM).toBeCloseTo(500, -2);
    expect(segments).toHaveLength(1);
  });

  it('answers null without a line', async () => {
    const { fetchSurface } = await load();
    expect(await fetchSurface([])).toBeNull();
    expect(await fetchSurface([at(0)])).toBeNull();
    expect(asked).toHaveLength(0);
  });
});

describe('fetchSurface, tiles in trouble', () => {
  /** 4 km eastward: three tiles. */
  const long = between(-800, 3200);
  const road = () => { ways = [{ line: [at(-900), at(3300)], tags: ROAD }]; };

  it('keeps the rest of the line when one tile is missing, and tries it again next time', async () => {
    road();
    let broken: string | null = null;
    instead = (id) => { broken ??= id; return id === broken ? new Response('', { status: 404 }) : null; };
    const { fetchSurface } = await load();
    const result = (await fetchSurface(long))!;
    expect(result.pct.unknown).toBeGreaterThan(0);
    expect(result.pct.paved).toBeGreaterThan(30);
    asked = [];
    instead = () => null;
    expect((await fetchSurface(long))!.pct.paved).toBe(100);
    expect(asked).toEqual([broken]);
  });

  it('asks a second time when the server stumbles', async () => {
    road();
    let failed = false;
    instead = () => { if (failed) return null; failed = true; return new Response('', { status: 502 }); };
    expect((await (await load()).fetchSurface(long))!.pct.paved).toBe(100);
  });

  it.each([
    ['every tile fails', () => new Response('', { status: 404 })],
    ['the tiles are not tiles', () => new Response('<html>not a tile</html>')],
    ['there is no network', () => { throw new TypeError('Failed to fetch'); }],
  ])('answers null when %s', async (_name, response) => {
    road();
    instead = response;
    expect(await (await load()).fetchSurface(long)).toBeNull();
  });

  it('answers null when the address of the tiles cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    expect(await (await load()).fetchSurface(long)).toBeNull();
  });

  it('reads an empty tile as a place without any way (open sea)', async () => {
    instead = () => new Response(new Uint8Array() as BodyInit);
    expect((await (await load()).fetchSurface(long))!.pct).toEqual({ paved: 0, unpaved: 0, trail: 0, unknown: 100 });
  });
});

describe('fetchSurface, several calls', () => {
  const line = between(-400, 400);

  it('reads each tile once for calls made together or later', async () => {
    ways = [{ line: [at(-400), at(400)], tags: ROAD }];
    const { fetchSurface } = await load();
    const [a, b] = await Promise.all([fetchSurface(line), fetchSurface(line.map((p) => [...p] as LngLat))]);
    expect(a).toEqual(b);
    await fetchSurface(line);
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('an aborted call answers null without failing the one waiting for the same tile', async () => {
    ways = [{ line: [at(-400), at(400)], tags: ROAD }];
    let release = () => {};
    const held = new Promise<null>((done) => { release = () => done(null); });
    instead = () => held as unknown as Promise<Response>;
    const { fetchSurface } = await load();
    const controller = new AbortController();
    const cancelled = fetchSurface(line, { signal: controller.signal });
    const other = fetchSurface(line);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
    controller.abort();
    expect(await cancelled).toBeNull();
    release();
    expect((await other)!.pct.paved).toBe(100);
    expect(new Set(asked).size).toBe(asked.length);
  });
});

describe('wayKind', () => {
  it.each([
    [{ class: 'track', surface: 'paved' }, 'paved'],
    [{ class: 'minor', surface: 'unpaved' }, 'unpaved'],
    [{ class: 'tertiary' }, 'paved'],
    [{ class: 'path', subclass: 'pedestrian' }, 'paved'],
    [{ class: 'track' }, 'trail'],
    [{ class: 'path', subclass: 'path' }, 'trail'],
    [{ class: 'path', subclass: 'path', mtb_scale: '1' }, 'unpaved'],
    // Mostly paved, but not surely: nothing is promised.
    [{ class: 'service' }, 'unknown'],
    [{ class: 'path', subclass: 'cycleway' }, 'unknown'],
    [{ class: 'path', subclass: 'footway' }, 'unknown'],
    [{ class: 'rail', surface: 'paved' }, null],
    [{ class: 'ferry' }, null],
    [{ class: 'minor_construction' }, null],
  ])('%o is %s', async (tags, kind) => {
    expect((await load()).wayKind(tags)).toBe(kind);
  });
});
