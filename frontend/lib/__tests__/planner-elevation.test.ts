/**
 * Climbing of a drawn line. The altimetry service is replaced by an invented
 * ground; the lines are invented too, never someone's ride.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type LngLat = [number, number];
/** Metres to degrees along a parallel at 43.6°. */
const LON_PER_M = 1 / (111_195 * Math.cos((43.6 * Math.PI) / 180));
/** A line heading east, one position every `every` metres. */
const eastward = (metres: number, every = 20): LngLat[] => (
  Array.from({ length: Math.round(metres / every) + 1 }, (_, i) => [3.5 + i * every * LON_PER_M, 43.6])
);
const metresEast = (lon: number) => (lon - 3.5) / LON_PER_M;

/** The altitude the service gives `x` metres east of the start. */
let ground: (x: number) => number;
let reply: ((asked: number[], n: number) => Response | Promise<Response>) | null;
let requests: { lons: number[]; at: number }[];

const answer = (elevations: number[]) => new Response(JSON.stringify({ elevations }));

/** Fresh module each time: its cache and its queue live as long as the page. */
const load = () => import('@/lib/planner/elevation');
/** Lets the queue and the network mock run while waiting for the result. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  ground = () => 100;
  reply = null;
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const lons = (JSON.parse(init.body as string) as { lon: string }).lon.split('|').map(Number);
    requests.push({ lons, at: Date.now() });
    init.signal?.throwIfAborted();
    return reply ? reply(lons, requests.length) : answer(lons.map((lon) => ground(metresEast(lon))));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fetchElevation', () => {
  it('gives one altitude per position, and the climbing', async () => {
    ground = (x) => 100 + x * 0.05;
    const line = eastward(4000);
    const result = (await settle((await load()).fetchElevation(line)))!;
    expect(result.elevations).toHaveLength(line.length);
    expect(result.elevations[0]).toBeCloseTo(100, 0);
    expect(result.elevations[100]).toBeCloseTo(200, 0);
    expect(result.ascentM).toBeGreaterThanOrEqual(198);
    expect(result.ascentM).toBeLessThanOrEqual(200);
    expect(result).toMatchObject({ descentM: 0, minM: 100, maxM: 300, complete: true });
  });

  it('does not turn the roughness of the ground into climbing', async () => {
    // A flat towpath read on its bank: 2 m up and down every 60 m.
    ground = (x) => 30 + 2 * Math.sin((x / 60) * 2 * Math.PI);
    const result = (await settle((await load()).fetchElevation(eastward(10_000))))!;
    expect(result).toMatchObject({ ascentM: 0, descentM: 0 });
  });

  it('samples a straight stretch of several km between its two positions', async () => {
    ground = (x) => 100 + 200 * Math.sin((x / 6000) * Math.PI); // a hill between the two ends
    const result = (await settle((await load()).fetchElevation([[3.5, 43.6], [3.5 + 6000 * LON_PER_M, 43.6]])))!;
    expect(result.elevations).toHaveLength(2);
    expect(result.samples.length).toBeGreaterThan(200);
    expect(result.ascentM).toBeGreaterThan(190);
    expect(result.descentM).toBeGreaterThan(190);
  });

  it('leaves an unknown altitude unknown, never 0', async () => {
    // The last kilometre is over the border.
    reply = (lons) => answer(lons.map((lon) => (metresEast(lon) > 2000 ? -99999 : 250)));
    const line = eastward(3000);
    const result = (await settle((await load()).fetchElevation(line)))!;
    expect(result.complete).toBe(false);
    expect(result.elevations[0]).toBe(250);
    expect(result.elevations[line.length - 1]).toBeNull();
    expect(result).toMatchObject({ minM: 250, maxM: 250, ascentM: 0, descentM: 0 });
  });

  it('fills a short hole from both sides', async () => {
    reply = (lons) => answer(lons.map((lon) => {
      const x = metresEast(lon);
      return x > 1000 && x < 1100 ? -99999 : 100 + x * 0.1;
    }));
    const result = (await settle((await load()).fetchElevation(eastward(2000))))!;
    expect(result.complete).toBe(true);
    expect(result.elevations[52]).toBeCloseTo(204, 0);
  });

  it('answers null when nothing is known at all, or there is no line', async () => {
    ground = () => -99999;
    const { fetchElevation } = await load();
    expect(await settle(fetchElevation(eastward(1000)))).toBeNull();
    expect(await settle(fetchElevation([]))).toBeNull();
    expect(await settle(fetchElevation([[3.5, 43.6]]))).toBeNull();
    expect(await settle(fetchElevation([[3.5, 43.6], [3.5, 43.6]]))).toBeNull();
  });

  it('cuts a long line into small requests, at most 4 a second', async () => {
    const result = await settle((await load()).fetchElevation(eastward(60_000)));
    expect(result).not.toBeNull();
    expect(requests.length).toBeGreaterThanOrEqual(4);
    for (const { lons } of requests) {
      expect(lons.length).toBeLessThanOrEqual(600);
      expect(metresEast(Math.max(...lons)) - metresEast(Math.min(...lons))).toBeLessThanOrEqual(15_100);
    }
    requests.slice(1).forEach(({ at }, i) => expect(at - requests[i].at).toBeGreaterThanOrEqual(250));
  });

  it('waits and tries again when told to slow down', async () => {
    reply = (lons, n) => (n === 1 ? new Response('', { status: 429 }) : answer(lons.map(() => 80)));
    const result = await settle((await load()).fetchElevation(eastward(1000)));
    expect(result?.minM).toBe(80);
    expect(requests).toHaveLength(2);
    expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(5000);
  });

  it.each([
    ['the service is down', () => new Response('', { status: 503 })],
    ['the request is refused', () => new Response('{}', { status: 400 })],
    ['the answer is not what was asked', () => answer([1, 2])],
    ['the answer is not JSON', () => new Response('<html>')],
    ['there is no network', () => { throw new TypeError('Failed to fetch'); }],
  ])('answers null when %s', async (_name, response) => {
    reply = response;
    expect(await settle((await load()).fetchElevation(eastward(1000)))).toBeNull();
  });

  it('gives up on a service that never answers', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('timeout')));
    })));
    expect(await settle((await load()).fetchElevation(eastward(1000)))).toBeNull();
  });

  it('keeps what it received when another part failed', async () => {
    const { fetchElevation } = await load();
    const line = eastward(40_000);
    reply = (lons, n) => (n === 2 ? new Response('{}', { status: 400 }) : answer(lons.map(() => 90)));
    expect(await settle(fetchElevation(line))).toBeNull();
    const sent = requests.length;
    expect(await settle(fetchElevation(line))).not.toBeNull();
    expect(requests.length).toBe(sent + 1);
  });
});

describe('fetchElevation, several calls', () => {
  it('knows a line by its positions, not by its array', async () => {
    const { fetchElevation } = await load();
    const both = Promise.all([fetchElevation(eastward(5000)), fetchElevation(eastward(5000))]);
    const [a, b] = await settle(both);
    expect(requests).toHaveLength(1);
    expect(a).toEqual(b);
    await settle(fetchElevation(eastward(5000)));
    expect(requests).toHaveLength(1);
  });

  it('asks only for the new part when a line grows', async () => {
    const { fetchElevation } = await load();
    await settle(fetchElevation(eastward(10_000)));
    const known = Math.max(...requests.flatMap((r) => r.lons));
    requests = [];
    await settle(fetchElevation(eastward(11_000)));
    expect(requests).toHaveLength(1);
    expect(Math.min(...requests[0].lons)).toBeGreaterThanOrEqual(known);
  });

  it('an aborted call answers null at once, without failing the other one', async () => {
    const { fetchElevation } = await load();
    let finish = () => {};
    reply = (lons) => new Promise((done) => { finish = () => done(answer(lons.map(() => 70))); });
    const controller = new AbortController();
    const cancelled = fetchElevation(eastward(3000), { signal: controller.signal });
    const other = fetchElevation(eastward(3000));
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    expect(await cancelled).toBeNull();
    finish();
    expect((await settle(other))?.minM).toBe(70);
    expect(requests).toHaveLength(1);
  });

  it('a call aborted before it starts sends nothing', async () => {
    const { fetchElevation } = await load();
    expect(await settle(fetchElevation(eastward(3000), { signal: AbortSignal.abort() }))).toBeNull();
    expect(requests).toHaveLength(0);
  });
});

describe('withStructures', () => {
  it('stays level on a bridge and through a tunnel', async () => {
    // Level way at 300 m, a 40 m deep valley then a 60 m high hill.
    ground = (x) => (x > 1000 && x < 1200 ? 260 : x > 3000 && x < 3400 ? 360 : 300);
    const { fetchElevation, withStructures } = await load();
    const line = eastward(5000);
    const raw = (await settle(fetchElevation(line)))!;
    expect(raw.ascentM).toBeGreaterThan(80);
    const level = withStructures(raw, [
      { kind: 'bridge', fromM: 1000, toM: 1200 },
      { kind: 'tunnel', fromM: 3000, toM: 3400 },
    ]);
    expect(level).toMatchObject({ ascentM: 0, descentM: 0, minM: 300, maxM: 300 });
    expect(level.elevations).toHaveLength(line.length);
    // Raw result untouched, and still correctable.
    expect(raw.ascentM).toBeGreaterThan(80);
  });

  it('uses the one side it has when the line ends on the bridge', async () => {
    ground = (x) => (x > 1800 ? 200 : 300);
    const { fetchElevation, withStructures } = await load();
    const raw = (await settle(fetchElevation(eastward(2000))))!;
    const level = withStructures(raw, [{ kind: 'bridge', fromM: 1800, toM: 2000 }]);
    expect(level).toMatchObject({ descentM: 0, minM: 300 });
  });

  it('gives the result back as it is without a bridge or a tunnel', async () => {
    const { fetchElevation, withStructures } = await load();
    const raw = (await settle(fetchElevation(eastward(1000))))!;
    expect(withStructures(raw, [])).toBe(raw);
  });
});

describe('factsWithin (a file about to be made)', () => {
  it('keeps the altitudes that came, even when the ground never does', async () => {
    const altimetry = fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => (
      url.includes('altimetrie') ? altimetry(url, init) : new Promise(() => {}))); // tiles: no answer
    ground = (x) => 100 + x * 0.05;
    const { factsWithin } = await import('@/lib/planner/route-facts');
    const { relief, surface } = await settle(factsWithin(eastward(4000), 12_000, 4_000));
    expect(relief!.ascentM).toBeGreaterThan(190);
    expect(surface).toBeNull();
  });

  it('has the time to ask for the altitudes of 200 km', async () => {
    reply = async (lons) => {
      await new Promise((r) => setTimeout(r, 200));
      return answer(lons.map(() => 100));
    };
    const { factsWithin } = await import('@/lib/planner/route-facts');
    const line = eastward(200_000);
    const { relief } = await settle(factsWithin(line, 12_000, 4_000));
    expect(relief!.elevations).toHaveLength(line.length);
  });
});
