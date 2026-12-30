/** Reading the trace network: one file, read by pieces, from servers that behave or not. */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { at, networkFile, type Way } from './helpers/trace-network';
import { httpRangeReader, NetworkStore } from '@/lib/planner/network-store';
import { answerRequest, type PlannerRequest } from '@/lib/planner/service';
import { hasTraceNetwork, resolveTraceNetworkUrl } from '@/lib/cdn-cache';
import { startPlanner } from '@/lib/planner/client';
import { lineMetres } from '@/lib/planner/plan';
import type { Leg, LngLat, PlannerSport } from '@/lib/planner/types';

const WAYS: Way[] = [{ through: [[-3000, 0], [3000, 0]], offroad: 9 }];
const FILE = networkFile(WAYS);
const PROPOSE = {
  op: 'propose' as const, sport: 'offroad' as const, from: at(-2000, 0), to: at(2000, 0), count: 1, avoid: [],
} satisfies PlannerRequest;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A server for the file: `ranges` false = it always sends the whole file. */
function serve({ ranges = true, status = 0 } = {}) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string>).Range;
    asked.push(range);
    if (status) return new Response('', { status });
    if (!ranges) return new Response(FILE.slice(), { status: 200 });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range)!;
    return new Response(FILE.slice(Number(from), Number(to) + 1), { status: 206 });
  });
  return asked;
}

describe('the network file', () => {
  it.each([true, false])('gives the same way whether the server knows ranges (%s) or not', async (ranges) => {
    const asked = serve({ ranges });
    const store = new NetworkStore(httpRangeReader('https://tiles.test/network.bin'));
    const reply = await answerRequest(store, PROPOSE);
    expect(reply).toMatchObject({ ok: true });
    expect(reply.ok && (reply.answer as unknown[]).length).toBe(1);
    // A second search reads nothing more.
    const reads = asked.length;
    await answerRequest(store, PROPOSE);
    expect(asked).toHaveLength(reads);
  });

  it('says it is unavailable, then works once the server is back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = new NetworkStore(httpRangeReader('https://tiles.test/network.bin'));
    serve({ status: 503 });
    expect(await answerRequest(store, PROPOSE)).toEqual({ ok: false, failure: 'unavailable' });
    serve();
    expect(await answerRequest(store, PROPOSE)).toMatchObject({ ok: true });
  });

  it('refuses a page sent in place of the file', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response('<!doctype html><html></html>', { status: 200 }));
    const store = new NetworkStore(httpRangeReader('https://tiles.test/network.bin'));
    expect(await answerRequest(store, PROPOSE)).toEqual({ ok: false, failure: 'unavailable' });
  });

  it('gives up on a server that never answers, and on a file cut short', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => new Promise((_ok, fail) => {
      init.signal!.addEventListener('abort', () => fail(new Error('aborted')));
    }));
    const silent = answerRequest(new NetworkStore(httpRangeReader('https://tiles.test/network.bin')), PROPOSE);
    const pointer = resolveTraceNetworkUrl('https://site.test');
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(await silent).toEqual({ ok: false, failure: 'unavailable' });
    expect(await pointer).toBeNull();
    // Half an index, then the whole file: the bad read is not kept.
    let whole = false;
    const store = new NetworkStore(async (start, length) => FILE.slice(start, whole ? start + length : 60).buffer as ArrayBuffer);
    expect(await answerRequest(store, PROPOSE)).toEqual({ ok: false, failure: 'unavailable' });
    whole = true;
    expect(await answerRequest(store, PROPOSE)).toMatchObject({ ok: true });
  });

  it('refuses a trip that would load half a country', async () => {
    serve();
    const store = new NetworkStore(httpRangeReader('https://tiles.test/network.bin'));
    expect(await answerRequest(store, { ...PROPOSE, to: at(-2000, 150_000) })).toEqual({ ok: false, failure: 'too-far' });
  });
});

describe('the file written by the build', () => {
  // `backend/scripts/make_trace_network_fixture.py`: invented rides at sea, a line
  // every 2 km, through the real build. Its header describes the places.
  const built = fs.readFileSync(path.resolve(__dirname, '../../../e2e/fixtures/trace-network.bin'));
  const store = new NetworkStore(async (start, length) => Uint8Array.from(built.subarray(start, start + length)).buffer);
  const place = (column: number, row: number): LngLat => [
    3.98 + (column * 2000) / (111_195 * Math.cos((42.94 * Math.PI) / 180)), 42.895 + (row * 2000) / 111_195];
  const ways = async (sport: PlannerSport, from: LngLat, to: LngLat) => {
    const reply = await answerRequest(store, { op: 'propose', sport, from, to, count: 3, avoid: [] });
    if (!reply.ok) throw new Error(reply.failure);
    return reply.answer as Leg[];
  };
  const passesBy = (leg: Leg, spot: LngLat) => leg.line.some((p) => lineMetres([p, spot]) < 40);

  it('gives the busiest road first, then other ones', async () => {
    const legs = await ways('route', place(0, 0), place(5, 5));
    expect(legs.length).toBeGreaterThan(1);
    expect(passesBy(legs[0], place(5, 0))).toBe(true);
    for (const leg of legs) expect(lineMetres(leg.line) / 1000).toBeCloseTo(20, 0);
  });

  it('keeps the sports apart', async () => {
    const [gravel] = await ways('offroad', place(0, 0), place(5, 5));
    expect(passesBy(gravel, place(1, 4))).toBe(true);
    expect(await ways('route', place(-1, 3.5), place(0, 3.5))).toEqual([]);
    expect((await ways('running', place(-1, 3.5), place(0, 3.5))).length).toBeGreaterThan(0);
  });

  it('does not turn on a bridge', async () => {
    const legs = await ways('route', place(3, 0.5), place(3.5, 1));
    expect(legs.some((leg) => passesBy(leg, place(3, 1)) && lineMetres(leg.line) < 2500)).toBe(false);
  });

  it('knows the way of a one-way road', async () => {
    const [along] = await ways('route', place(0, 3), place(5, 3));
    expect(passesBy(along, place(2.5, 3))).toBe(true);
    const [against] = await ways('route', place(5, 3), place(0, 3));
    expect(passesBy(against, place(2.5, 3))).toBe(false);
  });
});

describe('the worker', () => {
  it('is started again after its script failed once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    const started: string[] = [];
    vi.stubGlobal('Worker', class {
      onmessage: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      constructor() { started.push(broken ? 'broken' : 'fine'); if (broken) setTimeout(() => this.onerror?.({ message: 'network' })); }
      postMessage(data: { id?: number }) {
        if (data.id && !broken) setTimeout(() => this.onmessage?.({ data: { id: data.id, reply: { ok: true, answer: [] } } }));
      }
      terminate() {}
    });
    const client = startPlanner('https://tiles.test/network.bin');
    expect(await client.ask(PROPOSE)).toEqual({ ok: false, failure: 'unavailable' });
    broken = false;
    expect(await client.ask(PROPOSE)).toEqual({ ok: true, answer: [] });
    client.close();
    expect(await client.ask(PROPOSE)).toEqual({ ok: false, failure: 'unavailable' });
    expect(started).toEqual(['broken', 'fine']);
  });
});

describe('where the network is', () => {
  const pointer = (body: unknown, status = 200) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));

  it('comes from the pointer of the heatmap, as a full address (a worker has no page)', async () => {
    pointer({ latest_url: 'https://tiles.test/a.pmtiles', network_url: '/tiles/trace-network-v1.bin' });
    expect(await resolveTraceNetworkUrl('https://site.test')).toBe('https://site.test/tiles/trace-network-v1.bin');
  });

  it('is nowhere when the build published none, or the pointer cannot be read', async () => {
    pointer({ latest_url: 'https://tiles.test/a.pmtiles' });
    expect(await resolveTraceNetworkUrl('https://site.test')).toBeNull();
    pointer({}, 404);
    expect(await resolveTraceNetworkUrl('https://site.test')).toBeNull();
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    expect(await resolveTraceNetworkUrl('https://site.test')).toBeNull();
  });

  it('the drawing tool is hidden only when the build says it has none', async () => {
    pointer({ latest_url: 'https://tiles.test/a.pmtiles' });
    expect(await hasTraceNetwork('https://site.test')).toBe(false);
    pointer({ latest_url: 'https://tiles.test/a.pmtiles', network_url: '/tiles/trace-network-v1.bin' });
    expect(await hasTraceNetwork('https://site.test')).toBe(true);
    pointer({}, 404);
    expect(await hasTraceNetwork('https://site.test')).toBe(true);
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    expect(await hasTraceNetwork('https://site.test')).toBe(true);
  });
});
