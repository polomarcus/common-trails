// @vitest-environment jsdom
/**
 * « Supprimer cette trace » on /map. The privacy page promised a deletion that no
 * screen offered. Drives the REAL page, card and API client; only the MapLibre
 * canvas and the network are faked. Invented traces.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const fake = vi.hoisted(() => {
  const sources: Record<string, any> = {};
  const layers: Record<string, any> = {};
  const filters: Record<string, any> = {};
  const handlers: { type: string; layer: string | null; run: (e: any) => void }[] = [];
  const under: { hits: { layer: string; properties: any }[] } = { hits: [] };
  const page: { ready: (m: unknown) => void } = { ready: () => {} };
  const own: Record<string, unknown> = {
    addSource: (id: string, spec: any) => { sources[id] = { ...spec, setData(d: unknown) { this.data = d; } }; },
    getSource: (id: string) => sources[id],
    removeSource: (id: string) => { delete sources[id]; },
    addLayer: (spec: { id: string }) => { layers[spec.id] = spec; delete filters[spec.id]; }, // a new layer has no filter
    getLayer: (id: string) => layers[id],
    removeLayer: (id: string) => { delete layers[id]; },
    setFilter: (id: string, filter: unknown) => { filters[id] = filter; },
    getStyle: () => ({ layers: Object.values(layers) }),
    on: (type: string, layer: any, run: any) => { handlers.push(run ? { type, layer, run } : { type, layer: null, run: layer }); },
    getBounds: () => ({ getSouthWest: () => ({ lng: 0, lat: 40 }), getNorthEast: () => ({ lng: 10, lat: 50 }) }),
    getCenter: () => ({ lng: 3, lat: 43 }),
    getZoom: () => 12,
    project: () => ({ x: 100, y: 100 }),
    getCanvas: () => ({ style: {} }),
    getContainer: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 700, width: 390, height: 700 }) }),
    queryRenderedFeatures: (_: unknown, { layers: wanted }: { layers: string[] }) => under.hits.filter((h) => wanted.includes(h.layer)),
    hasImage: () => true,
    doubleClickZoom: { enable: () => {}, disable: () => {} },
  };
  const map = new Proxy(own, { get: (o, k: string) => (k in o ? o[k] : () => undefined) });
  return { sources, layers, filters, handlers, under, page, map };
});
vi.mock('next/dynamic', () => ({
  default: (load: () => unknown) => (String(load).includes('RoutePlanner')
    ? () => React.createElement('div', { 'data-testid': 'planner' })
    : function FakeMap({ onMapReady }: { onMapReady: (m: unknown) => void }) {
      React.useEffect(() => { fake.page.ready = onMapReady; onMapReady(fake.map); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/map' }));
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('@/lib/maplibre', () => ({
  loadMaplibre: async () => ({
    Marker: class {
      setLngLat() { return this; }
      addTo() { return this; }
      remove() { return this; }
    },
  }),
}));
vi.mock('@/lib/pmtiles-protocol', async (original) => ({
  ...(await original<typeof import('@/lib/pmtiles-protocol')>()),
  addPMTilesSource: async (source: { getKey: () => string }) => `pmtiles://${source.getKey()}`,
}));
vi.mock('@/components/map/MapActivitiesNotice', async (original) => {
  const real = await original<typeof import('@/components/map/MapActivitiesNotice')>();
  return {
    ...real,
    MAP_ACTIVITIES_LIMIT: 3, // the three rides below fill the list
    default: (props: React.ComponentProps<typeof real.default>) => React.createElement(React.Fragment, null,
      React.createElement('div', { 'data-testid': 'returned' }, String(props.count)),
      React.createElement(real.default, props)),
  };
});

import MapPage from '@/app/map/page';
import { I18nProvider } from '@/lib/i18n';
import en from '@/lib/translations/en';
import fr from '@/lib/translations/fr';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ride = (id: string, name: string, undated = false) => ({
  type: 'Feature',
  geometry: { type: 'LineString', coordinates: [[3, 43], [3.05, 43.05], [3.1, 43.1]] },
  properties: {
    id, name, sport: 'gravel', distance_m: 12_000, elevation_gain_m: 100, provider: 'file', undated,
    activity_date: '2024-03-02T07:30:00Z', created_at: '2024-03-02T07:30:00Z',
  },
});
const rides = () => [ride('a-1', 'Boucle des vignes'), ride('a-2', 'Prévue', true), ride('a-3', 'Col')];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const all = () => json({ type: 'FeatureCollection', features: rides() });
const hidden = (ids: string[]) => ['!', ['in', ['get', 'id'], ['literal', ids]]];
const LAYERS = ['user-activities-line', 'user-activities-glow', 'user-activities-hit'];

let container: HTMLDivElement;
let root: Root | null = null;
let deleted: string[];
let answer: () => Response | Promise<Response>;
let list: () => Response | Promise<Response>;
/** The private tile file is ready (the production case); false = the JSON list. */
let file: boolean;
const $ = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const click = async (id: string) => { await act(async () => { $(id)!.click(); }); await settle(); };

async function openMap(search = '') {
  window.history.replaceState(null, '', `/map${search}`);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><MapPage /></I18nProvider>));
  await settle();
}
/** A click on one of the rider's traces, as MapLibre reports it. */
async function clickTrace(id: string) {
  const hit = { layer: 'user-activities-hit', properties: { id } };
  fake.under.hits = [hit];
  await act(async () => {
    for (const h of [...fake.handlers]) {
      if (h.type !== 'click' || (h.layer && h.layer !== hit.layer)) continue;
      h.run({ lngLat: { lng: 3.05, lat: 43.05 }, point: { x: 10, y: 10 }, features: [hit] });
    }
  });
  await settle();
}

beforeEach(() => {
  for (const store of [fake.sources, fake.layers, fake.filters]) for (const k of Object.keys(store)) delete store[k];
  fake.handlers.length = 0;
  localStorage.clear();
  localStorage.setItem('user_id', 'u');
  deleted = [];
  answer = () => new Response(null, { status: 204 });
  list = all;
  file = false;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'DELETE') { deleted.push(url); return answer(); }
    if (url.includes('/me/activities?')) {
      return list();
    }
    if (file && url.endsWith('/me/heatmap/manifest')) {
      return json({ status: 'ready', version: 'v1', tiles_url: '/me/heatmap/v1.pmtiles', summary_url: '/me/heatmap/v1.json' });
    }
    if (file && url.endsWith('/v1.json')) {
      return json({ total: 3, activities: rides().map(({ properties }) => ({ ...properties, bbox: [3, 43, 3.1, 43.1], center: [3.05, 43.05], start: [3, 43] })) });
    }
    if (file && url.endsWith('/v1.pmtiles')) return new Response(new Uint8Array(127), { status: 206 });
    return json({}, 404);
  }) as unknown as typeof fetch;
  container = document.createElement('div');
  document.body.appendChild(container);
});
afterEach(() => { act(() => root?.unmount()); root = null; container.remove(); });

describe('/map — deleting one of my traces', () => {
  it('asks first, and says what happens next', async () => {
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    const asked = $('activity-delete-confirm')!.textContent!;
    expect(asked).toMatch(/«\sBoucle des vignes\s»/);
    expect(asked).toContain('définitif');
    expect(asked).toContain('prochaine reconstruction');
    expect(document.activeElement).toBe($('activity-delete-no')); // Enter alone deletes nothing
    expect(deleted).toEqual([]);

    await click('activity-delete-no');
    expect($('activity-delete-confirm')).toBeNull();
    expect(document.activeElement).toBe($('activity-delete')); // back where the keyboard was
    expect(deleted).toEqual([]);
  });

  it('deletes the trace, closes the card, and takes it off the map at once', async () => {
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatch(/\/me\/activities\/a-1$/);
    expect($('activity-delete')).toBeNull();
    expect($('activity-delete-confirm')).toBeNull();
    expect($('activity-deleted')!.textContent).toMatch(/Trace «\sBoucle des vignes\s» supprimée/);
    for (const layer of LAYERS) expect(fake.filters[layer]).toEqual(hidden(['a-1']));
    // The card is gone: the keyboard is on the message, not nowhere.
    expect($('activity-deleted')!.contains(document.activeElement)).toBe(true);

    // Its line may still be under the pointer (cached tile): it opens nothing.
    await clickTrace('a-1');
    expect($('activity-delete')).toBeNull();

    // A second deletion does not bring the first one back.
    await clickTrace('a-3');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect(fake.filters['user-activities-line']).toEqual(hidden(['a-1', 'a-3']));
    expect($('activity-deleted')!.textContent).toMatch(/«\sCol\s»/);
  });

  it('does not bring the trace back when the list was read just before the deletion', async () => {
    await openMap('?activity=a-1'); // its card is open, as from a link to the trace
    await click('activity-delete');
    // Another basemap: new layers, and the list asked again…
    let arrive = () => {};
    list = () => new Promise((r) => { const before = all(); arrive = () => r(before); });
    await act(async () => { fake.page.ready(fake.map); });
    await settle();
    // … and it lands, with the trace in it, once the trace is deleted.
    await click('activity-delete-yes');
    await act(async () => { arrive(); });
    await settle();
    expect($('activity-delete')).toBeNull(); // its card stays closed
    for (const layer of LAYERS) expect(fake.filters[layer]).toEqual(hidden(['a-1']));
    await clickTrace('a-1');
    expect($('activity-delete')).toBeNull();
    await clickTrace('a-3');
    expect($('activity-delete')).not.toBeNull();
  });

  it('works the same from the private tile file, and after a reload of its layers', async () => {
    file = true;
    await openMap();
    expect(fake.sources['user-activities'].type).toBe('vector');
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect(deleted).toHaveLength(1);
    for (const layer of LAYERS) expect(fake.filters[layer]).toEqual(hidden(['a-1']));

    // The file is only rebuilt later: read again, it still holds the trace.
    await act(async () => { fake.page.ready(fake.map); });
    await settle();
    for (const layer of LAYERS) expect(fake.filters[layer]).toEqual(hidden(['a-1']));
    await clickTrace('a-1');
    expect($('activity-delete')).toBeNull();
  });

  it('keeps saying that only the most recent traces are shown', async () => {
    await openMap();
    expect($('returned')!.textContent).toBe('3'); // = the limit: older ones are missing
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect($('returned')!.textContent).toBe('3');
  });

  it('says it in the empty card after the last trace, next to the import button', async () => {
    list = () => json({ type: 'FeatureCollection', features: [ride('a-1', 'Boucle des vignes')] });
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    // One message, in the card: a second box would cover the button.
    expect(container.querySelectorAll('[data-testid="activity-deleted"]')).toHaveLength(1);
    const card = $('map-empty-state')!;
    expect(card.contains($('activity-deleted'))).toBe(true);
    expect($('activity-deleted')!.textContent).toMatch(/Trace «\sBoucle des vignes\s» supprimée/);
    expect(card.contains($('map-empty-state-cta'))).toBe(true);
    expect(document.activeElement).toBe($('map-empty-state-dismiss'));
    await click('map-empty-state-dismiss');
    expect($('activity-deleted')).toBeNull();
    expect($('map-empty-state')).toBeNull();
  });

  it('keeps the trace and says so when the deletion fails, then lets me retry', async () => {
    answer = () => json({ detail: 'boom' }, 500);
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect($('activity-delete-error')!.textContent).toContain('Réessaie');
    expect(fake.filters['user-activities-line'] ?? null).toBeNull();
    expect($('activity-deleted')).toBeNull();
    expect($('activity-delete-confirm')!.contains(document.activeElement)).toBe(true);
    answer = () => new Response(null, { status: 204 });
    await click('activity-delete-yes');
    expect(deleted).toHaveLength(2);
    expect($('activity-deleted')).not.toBeNull();
  });

  it('treats a trace already deleted elsewhere as deleted', async () => {
    answer = () => json({ detail: 'Activity not found' }, 404);
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    await click('activity-delete-yes');
    expect($('activity-delete-error')).toBeNull();
    expect($('activity-deleted')).not.toBeNull();
  });

  it('does not talk about the common map for a trace that never was on it', async () => {
    await openMap();
    await clickTrace('a-2');
    await click('activity-delete');
    expect($('activity-delete-confirm')!.textContent).not.toContain('commune');
    await click('activity-delete-yes');
    expect($('activity-deleted')!.textContent).toMatch(/» supprimée\./);
    expect($('activity-deleted')!.textContent).not.toContain('commune');
  });

  it('starts from scratch on another trace: a confirmation is never carried over', async () => {
    await openMap();
    await clickTrace('a-1');
    await click('activity-delete');
    await clickTrace('a-3');
    expect($('activity-delete-confirm')).toBeNull();
    expect($('activity-delete')).not.toBeNull();
  });

  it('offers nothing while a route is being drawn', async () => {
    await openMap('?tracer=1&activity=a-1');
    expect($('planner')).not.toBeNull();
    expect($('activity-delete')).toBeNull();
    await clickTrace('a-1');
    expect($('activity-delete')).toBeNull();
  });
});

describe('the privacy page and the button', () => {
  it.each([['fr', fr], ['en', en]] as const)('names the button as it is written (%s)', (_, dict) => {
    const promise = dict['privacy.deleteActivity'];
    expect(promise).toContain(dict['map.activity.delete']);
    expect(promise).toContain(dict['map.toolbar.myHeatmap']);
  });
});
