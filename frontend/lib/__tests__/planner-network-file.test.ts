/** Reading the trace network: one file, read by pieces, from servers that behave or not. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { at, networkFile, type Way } from './helpers/trace-network';
import { httpRangeReader, NetworkStore } from '@/lib/planner/network-store';
import { answerRequest, type PlannerRequest } from '@/lib/planner/service';
import { resolveTraceNetworkUrl } from '@/lib/cdn-cache';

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

  it('refuses a trip that would load half a country', async () => {
    serve();
    const store = new NetworkStore(httpRangeReader('https://tiles.test/network.bin'));
    expect(await answerRequest(store, { ...PROPOSE, to: at(-2000, 150_000) })).toEqual({ ok: false, failure: 'too-far' });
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
});
