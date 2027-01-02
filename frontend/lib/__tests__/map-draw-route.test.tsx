// @vitest-environment jsdom
/**
 * Drawing a route on /map, from the toolbar button to the GPX and the account.
 * Drives the REAL page, panel, session and engine, on an invented network; only
 * the MapLibre canvas and the worker around the engine are replaced.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { at, networkFile, type Way } from './helpers/trace-network';

const fake = vi.hoisted(() => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const sources: Record<string, { data: any; setData: (d: any) => void }> = {};
  const layers: Record<string, any> = {};
  const handlers: { type: string; layer: string | null; run: (e: any) => void }[] = [];
  const jumps: unknown[] = [];
  const fits: unknown[] = [];
  const markers = new Set<any>();
  /** What is drawn under the pointer, by layer. */
  const under: { hits: { layer: string; properties: any }[] } = { hits: [] };
  /** Where any place shows on the screen. */
  const screen = { at: { x: 100, y: 100 } };
  /** Last filter and visibility given to each layer. */
  const shown: Record<string, { filter?: unknown; visibility?: unknown }> = {};
  const own: Record<string, unknown> = {
    setFilter: (id: string, filter: unknown) => { shown[id] = { ...shown[id], filter }; },
    setLayoutProperty: (id: string, _: string, visibility: unknown) => { shown[id] = { ...shown[id], visibility }; },
    addSource: (id: string, spec: any) => { sources[id] = { ...spec, setData(d: unknown) { this.data = d; } }; },
    getSource: (id: string) => sources[id],
    removeSource: (id: string) => { delete sources[id]; },
    addLayer: (spec: { id: string }) => { layers[spec.id] = spec; },
    getLayer: (id: string) => layers[id],
    removeLayer: (id: string) => { delete layers[id]; },
    getStyle: () => ({ layers: Object.values(layers) }),
    on: (type: string, layer: any, run: any) => { handlers.push(run ? { type, layer, run } : { type, layer: null, run: layer }); },
    off: (type: string, layer: any, run: any) => {
      const i = handlers.findIndex((h) => h.type === type && h.run === (run ?? layer));
      if (i >= 0) handlers.splice(i, 1);
    },
    fitBounds: (b: unknown) => { fits.push(b); },
    jumpTo: (o: unknown) => { jumps.push(o); },
    getBounds: () => ({ getSouthWest: () => ({ lng: 0, lat: 40 }), getNorthEast: () => ({ lng: 10, lat: 50 }) }),
    getCenter: () => ({ lng: 3, lat: 43 }),
    getZoom: () => 14,
    project: () => screen.at,
    getContainer: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 700, width: 390, height: 700 }) }),
    getCanvas: () => ({ style: {} }),
    queryRenderedFeatures: (_: unknown, { layers: wanted }: { layers: string[] }) => under.hits.filter((h) => wanted.includes(h.layer)),
    hasImage: () => true,
    doubleClickZoom: { enable: () => {}, disable: () => {} },
  };
  const map = new Proxy(own, { get: (o, k: string) => (k in o ? o[k] : () => undefined) });
  return { sources, layers, handlers, jumps, fits, markers, under, screen, shown, map };
});
const net = vi.hoisted(() => ({ files: {} as Record<string, Uint8Array> }));

vi.mock('next/dynamic', () => ({
  default: (load: () => Promise<{ default: React.ComponentType<any> }>) => {
    if (!String(load).includes('RoutePlanner')) {
      return function FakeMap({ onMapReady }: { onMapReady: (m: unknown) => void }) {
        React.useEffect(() => { onMapReady(fake.map); }, []); // eslint-disable-line react-hooks/exhaustive-deps
        return null;
      };
    }
    const Loaded = React.lazy(load);
    return function Dynamic(props: any) { return <React.Suspense fallback={null}><Loaded {...props} /></React.Suspense>; };
  },
}));
const pushed = vi.hoisted(() => [] as string[]);
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (url: string) => { pushed.push(url); }, replace: () => {} }), usePathname: () => '/map' }));
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('@/lib/maplibre', () => ({
  loadMaplibre: async () => ({
    Marker: class {
      element: HTMLElement; at = { lng: 0, lat: 0 }; ends: (() => void)[] = [];
      constructor({ element }: { element: HTMLElement }) { this.element = element; }
      setLngLat(p: any) { this.at = Array.isArray(p) ? { lng: p[0], lat: p[1] } : p; return this; }
      getLngLat() { return this.at; }
      on(_: string, run: () => void) { this.ends.push(run); return this; }
      addTo() { fake.markers.add(this); document.body.append(this.element); return this; }
      remove() { fake.markers.delete(this); this.element.remove(); }
    },
    Popup: class {},
  }),
}));
// The worker's job, on this side: same engine, same file format.
vi.mock('@/lib/planner/client', async () => {
  const { NetworkStore } = await import('@/lib/planner/network-store');
  const { answerRequest } = await import('@/lib/planner/service');
  return {
    startPlanner: (url: string | null) => {
      const store = new NetworkStore(async (start, length) => {
        const file = net.files[url ?? ''];
        if (!file) throw new Error('404');
        return file.slice(start, start + length).buffer as ArrayBuffer;
      });
      return { ask: (request: any) => (url ? answerRequest(store, request) : { ok: false, failure: 'unavailable' }), close: () => {} };
    },
  };
});

import MapPage from '@/app/map/page';
import '@/components/planner/RoutePlanner'; // loaded on demand by the page: have it ready
import PlannerPanel, { type PlannerPanelProps } from '@/components/planner/PlannerPanel';
import { PlannerSession } from '@/lib/planner/session';
import { I18nProvider } from '@/lib/i18n';
import { ROUTE_COLOR, ROUTE_EDGE_COLOR } from '@/lib/constants';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const WAYS: Way[] = [
  { through: [[-3000, 0], [3000, 0]], offroad: 9 },
  { through: [[-2000, 0], [-2000, 600], [2000, 600], [2000, 0]], offroad: 7 },
];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let container: HTMLDivElement;
let root: Root | null = null;
let pointer: Record<string, unknown>;
let routes: Record<string, Record<string, unknown>>;
let sent: { method: string; url: string; body: any }[];
let saveStatus: number;
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
/** The search and the save are over, however busy this computer is. */
const calm = async () => {
  await settle();
  for (let i = 0; i < 100; i++) {
    const confirm = $('planner-save-confirm') as HTMLButtonElement | null;
    if ($('planner')?.getAttribute('aria-busy') !== 'true' && !confirm?.disabled) return;
    await settle();
  }
};
const click = async (id: string) => { await act(async () => { $(id)!.click(); }); await calm(); };
const type = async (id: string, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const drawn = () => (fake.sources.planner?.data?.features ?? []) as { geometry: { coordinates: number[][] }; properties: { onTrace: boolean } }[];

/** A click on the map, on whatever `hit` says is drawn there. */
async function tap(east: number, north: number, ...hit: { layer: string; properties: any }[]) {
  const [lng, lat] = at(east, north);
  fake.under.hits = hit;
  await act(async () => {
    for (const h of [...fake.handlers]) {
      if (h.type !== 'click' || (h.layer && !hit.some((x) => x.layer === h.layer))) continue;
      h.run({ lngLat: { lng, lat }, point: { x: 10, y: 10 }, features: hit });
    }
  });
  await settle(80);
  await calm();
}

async function openMap(search = '') {
  window.history.replaceState(null, '', `/map${search}`);
  await act(async () => { root = createRoot(container); root.render(<I18nProvider><MapPage /></I18nProvider>); });
  await settle(120);
}
async function leave() { await act(async () => { root?.unmount(); }); root = null; }

beforeEach(() => {
  net.files = { 'https://tiles.test/network.bin': networkFile(WAYS) };
  pointer = { latest_url: 'https://tiles.test/a.pmtiles', network_url: 'https://tiles.test/network.bin' };
  routes = {};
  sent = [];
  saveStatus = 201;
  pushed.length = 0;
  fake.handlers.length = 0; fake.jumps.length = 0; fake.fits.length = 0; fake.under.hits = []; fake.screen.at = { x: 100, y: 100 };
  for (const store of [fake.sources, fake.layers]) for (const key of Object.keys(store)) delete store[key];
  localStorage.clear();
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('heatmap-display.json')) return json(pointer);
    if (/\/routes(\/[\w-]+)?$/.test(url)) {
      // Like the real one: the owner is told to the owner only, who alone may change the route.
      const me = localStorage.getItem('user_id');
      if (method === 'GET') {
        const route = routes[url.split('/').pop()!];
        return route ? json({ ...route, owner_id: route.owner_id === me ? me : null }) : json({}, 404);
      }
      const body = JSON.parse(String(init!.body));
      sent.push({ method, url, body });
      if (saveStatus >= 400) return json({ detail: 'Limite atteinte : 500 itinéraires par compte' }, saveStatus);
      const id = method === 'POST' ? 'r-new' : url.split('/').pop()!;
      if (method === 'PUT' && routes[id].owner_id !== me) return json({}, 403);
      if (body.based_on && body.based_on !== routes[id].revision) return json({}, 412);
      const revision = body.geometry_geojson ? `rev-${sent.length}` : routes[id].revision;
      routes[id] = { ...routes[id], ...body, id, owner_id: 'u-1', revision };
      return json(routes[id], saveStatus);
    }
    if (url.includes('/auth/email/request')) { sent.push({ method, url, body: JSON.parse(String(init!.body)) }); return json({ ok: true }); }
    if (url.includes('/me/activities')) return json({ type: 'FeatureCollection', features: [] });
    return json([]);
  });
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(async () => {
  await leave();
  container.remove();
  vi.unstubAllGlobals();
});

describe('drawing a route on /map', () => {
  it('two taps give ways that follow the traces, and one is chosen', async () => {
    await openMap();
    await click('map-draw-btn');
    expect(window.location.search).toContain('tracer=1');
    expect($('planner')).not.toBeNull();
    await tap(-3000, 0);
    await tap(3000, 0);
    expect($('planner-distance')!.textContent).toBe('6.0 km');
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(2);
    expect(drawn().every((f) => f.properties.onTrace)).toBe(true);
    // The other way is on the map too: a tap on it takes it.
    await tap(0, 600);
    expect($('planner-option-1')!.getAttribute('aria-pressed')).toBe('true');
    expect($('planner-distance')!.textContent).toBe('7.2 km');
    await click('planner-undo');
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(1);
  });

  it('the line being drawn has the colours of an opened itinerary, not those of a heatmap', async () => {
    await openMap();
    await click('map-draw-btn');
    const paint = (id: string) => (fake.layers[id] as unknown as { paint: Record<string, unknown> }).paint['line-color'];
    expect(paint('planner-line')).toBe(ROUTE_COLOR);
    expect(paint('planner-casing')).toContain(ROUTE_EDGE_COLOR);
  });

  it('a tap while drawing opens nothing else', async () => {
    await openMap();
    const trail = { layer: 'community-trails-hit', properties: { sport: 'gravel', pass_count: 4, user_count: 2 } };
    await click('map-draw-btn');
    await tap(0, 0, trail);
    expect(container.textContent).not.toContain('contributeur');
    expect($('planner-point')).not.toBeNull();
    await click('planner-close');
    expect($('planner')).toBeNull();
    expect($('planner-point')).toBeNull();
    expect(window.location.search).not.toContain('tracer');
    await tap(0, 0, trail);
    expect(container.textContent).toContain('contributeur');
  });

  it('a tap on the line adds a point there; dragging it, then removing it, work', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await tap(500, 0); // at once: the canvas has not painted the line yet
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(3);
    const middle = [...fake.markers].find((m: any) => m.element.classList.contains('planner-point-middle')) as any;
    const [lng, lat] = at(0, 600);
    middle.setLngLat({ lng, lat });
    await act(async () => { for (const end of middle.ends) end(); });
    await settle(80);
    expect($('planner-distance')!.textContent).toBe('7.2 km');
    await act(async () => { middle.element.click(); });
    await click('planner-remove-point');
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(2);
  });

  it('says so where nobody went, and when there is no network at all', async () => {
    await openMap('?tracer=1');
    await tap(0, 0);
    await tap(0, 2500);
    expect($('planner-notice-no-trace')).not.toBeNull();
    expect($('planner-off-trace')!.textContent).toContain('2.5 km');
    await leave();
    localStorage.clear();
    delete pointer.network_url;
    await openMap('?tracer=1');
    expect($('planner-notice-unavailable')).not.toBeNull(); // before the first tap
    await tap(0, 0);
    await tap(1500, 0);
    expect($('planner-notice-unavailable')).not.toBeNull();
    expect($('planner-distance')!.textContent).toBe('1.5 km'); // drawing goes on
  });

  it('a long way round on the road: says so, and offers to try off-road', async () => {
    net.files['https://tiles.test/network.bin'] = networkFile([
      WAYS[0], { through: [[-2000, 0], [-2000, 2500], [2000, 2500], [2000, 0]], route: 9 }]);
    await openMap('?tracer=1');
    await click('planner-sport-route');
    await tap(-2000, 0);
    await tap(2000, 0);
    expect($('planner-notice-long-way')).not.toBeNull();
    expect($('planner-distance')!.textContent).toBe('8.9 km');
    await click('planner-redo-offroad');
    expect($('planner-distance')!.textContent).toBe('4.0 km');
    expect($('planner-notice-long-way')).toBeNull();
    for (const bike of ['gravel', 'mtb']) expect($(`planner-sport-${bike}`)!.getAttribute('aria-pressed')).toBe('true');
    expect($('planner-now-in')!.textContent).toContain('Gravel / VTT'); // the next points too
    await tap(3000, 0);
    expect($('planner-now-in')).toBeNull(); // said once
    await click('planner-undo');
    await click('planner-undo');
    expect($('planner-distance')!.textContent).toBe('8.9 km');
    expect($('planner-sport-route')!.getAttribute('aria-pressed')).toBe('true');
    // Off-road, there is no wider sport to try.
    await click('planner-clear');
    await click('planner-sport-gravel');
    await tap(0, 0);
    await tap(0, 1800);
    expect($('planner-notice-no-trace')).not.toBeNull();
    expect($('planner-redo-offroad')).toBeNull();
  });

  it('nobody ran there, nor rode: says so, and the drawing stays a run', async () => {
    await openMap('?tracer=1');
    await click('planner-sport-running');
    expect($('planner')!.textContent).toContain('course à pied sont encore rares'); // before the first tap
    await tap(0, 2500);
    await tap(3000, 2500);
    const line = drawn();
    await click('planner-redo-offroad');
    expect($('planner-notice-neither')!.textContent).toContain('Gravel / VTT');
    expect($('planner-now-in')).toBeNull();
    expect($('planner-redo-offroad')).toBeNull();
    expect($('planner-sport-running')!.getAttribute('aria-pressed')).toBe('true');
    expect(drawn()).toEqual(line);
  });

  it('only offers to draw the last leg again: not after a point in the middle has moved', async () => {
    net.files['https://tiles.test/network.bin'] = networkFile([{ through: [[-3000, 0], [3000, 0]], route: 9 }]);
    await openMap('?tracer=1');
    await click('planner-sport-route');
    for (const east of [-3000, 0, 3000]) await tap(east, 0);
    const middle = [...fake.markers].find((m: any) => m.element.classList.contains('planner-point-middle')) as any;
    const [lng, lat] = at(0, 2500);
    middle.setLngLat({ lng, lat });
    await act(async () => { for (const end of middle.ends) end(); });
    await settle(80);
    expect($('planner-notice-no-trace')).not.toBeNull();
    expect($('planner-redo-offroad')).toBeNull();
  });

  it('is not offered while the heatmap has no network to follow, but never disappears from a drawing', async () => {
    await openMap();
    expect($('map-draw-btn')).not.toBeNull();
    await leave();
    delete pointer.network_url;
    await openMap();
    expect($('map-draw-btn')).toBeNull();
    await leave();
    await openMap('?tracer=1');
    expect($('map-draw-btn')).not.toBeNull(); // it closes the drawing
  });

  it('another sport: says that the line already there has not changed', async () => {
    await openMap('?tracer=1');
    await click('planner-sport-running');
    expect($('planner-notice-other-sport')).toBeNull();
    await click('planner-sport-gravel');
    await tap(-3000, 0);
    await tap(3000, 0);
    const line = drawn();
    await click('planner-sport-running');
    expect($('planner-notice-other-sport')).not.toBeNull();
    expect(drawn()).toEqual(line);
  });

  it('shows the ways to choose from when they are off the screen, and never moves the map for an edit', async () => {
    await openMap('?tracer=1');
    await tap(-2500, 0);
    expect(fake.fits).toHaveLength(0);
    fake.screen.at = { x: 100, y: -900 }; // zoomed on the finish: the start is far away
    await tap(2500, 0);
    expect(fake.fits).toHaveLength(1);
    const [[west, south], [east, north]] = fake.fits[0] as number[][];
    const [start, end, detour] = [at(-2500, 0), at(2500, 0), at(0, 600)];
    expect(west).toBeLessThanOrEqual(start[0] + 1e-5); expect(east).toBeGreaterThanOrEqual(end[0] - 1e-5);
    expect(south).toBeLessThanOrEqual(start[1] + 1e-5); expect(north).toBeGreaterThanOrEqual(detour[1] - 1e-4); // the other way too

    await tap(0, 0); // a point on the line
    await tap(2900, 0); // one step further
    expect(fake.fits).toHaveLength(1);
    await click('planner-back'); // asked for from the panel: the way back is somewhere off the screen
    expect(fake.fits).toHaveLength(2);
    fake.screen.at = { x: 100, y: 100 };
    if ($('planner-option-1')) await click('planner-option-1'); // in sight already
    expect(fake.fits).toHaveLength(2);
  });

  it('makes a loop in one tap, and says its length first', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    const button = $('planner-back')!;
    expect(document.querySelectorAll('[data-testid="planner-back"]')).toHaveLength(1);
    // Right under the ways to choose from.
    expect($('planner-option-1')!.parentElement!.nextElementSibling).toBe(button);
    expect(button.textContent).toBe('Faire une boucle · 13.2 km en tout');
    await click('planner-back');
    expect($('planner-distance')!.textContent).toBe('13.2 km');
    expect(($('planner-back') as HTMLButtonElement).disabled).toBe(true); // with the other tools, as it is done
    await click('planner-undo');
    expect($('planner-distance')!.textContent).toBe('6.0 km');
  });

  it('comes back the same way in one tap', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-twice');
    expect($('planner-distance')!.textContent).toBe('12.0 km');
    expect($('planner-option-0')).toBeNull();
    expect(['planner-twice', 'planner-back'].map((id) => ($(id) as HTMLButtonElement).disabled)).toEqual([true, true]);
    await click('planner-undo');
    expect($('planner-distance')!.textContent).toBe('6.0 km');
  });

  it('a drawing cleared while its name is asked: the next one does not open on the question', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    expect($('planner-name')).not.toBeNull();
    expect($('planner-clear')).toBeNull(); // one thing at a time
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })); });
    await calm();
    expect($('planner-distance')).toBeNull();
    await tap(3000, 500);
    expect($('planner-distance')).not.toBeNull();
    expect($('planner-name')).toBeNull();
  });

  it.each([
    ['in the open', { x: 200, y: 300 }, 0],
    ['under the settings, on the left', { x: 50, y: 300 }, 1],
    ['under the bar of the route, at the bottom', { x: 200, y: 660 }, 1],
  ])('moves the map to show a way %s: only if needed', async (_where, place, moves) => {
    const size = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [x, y, width, height] = this.matches('.planner-card') ? [0, 0, 100, 400] : this.matches('.planner-dock') ? [0, 600, 390, 100] : [0, 0, 0, 0];
      return new DOMRect(x, y, width, height);
    });
    try {
      await openMap('?tracer=1');
      await tap(-2500, 0);
      fake.screen.at = place;
      await tap(2500, 0);
      expect(fake.fits).toHaveLength(moves);
    } finally { size.mockRestore(); }
  });

  it('what has only a drawing for a label has a name', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    expect(['planner-undo', 'planner-redo', 'planner-clear', 'planner-close'].map((id) => $(id)!.getAttribute('aria-label')))
      .toEqual(['Annuler', 'Rétablir', 'Effacer', 'Quitter le tracé']);
  });

  it('goes on after the map was rebuilt while the page was open', async () => {
    await openMap('?tracer=1');
    // Before anything was read: the address found on opening leads nowhere now.
    net.files = { 'https://tiles.test/network-2.bin': networkFile(WAYS) };
    pointer.network_url = 'https://tiles.test/network-2.bin';
    await tap(-3000, 0);
    await tap(3000, 0);
    expect($('planner-notice-unavailable')).toBeNull();
    expect(drawn().map((f) => f.properties.onTrace)).toEqual([true]);
  });

  it('a refused move puts the point back where the drawing has it', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    const end = [...fake.markers].find((m: any) => m.element.classList.contains('planner-point-end')) as any;
    const { lng, lat } = end.getLngLat();
    end.setLngLat({ lng: lng + 5, lat }); // some 400 km away in one go
    await act(async () => { for (const run of end.ends) run(); });
    await calm();
    expect($('planner-notice-too-far')).not.toBeNull();
    expect(end.getLngLat()).toEqual({ lng, lat });
  });

  /** The mouse on the map; `target`: what it is really on. */
  const fire = async (type: string, east: number, north: number, x: number, target?: Element) => {
    const [lng, lat] = at(east, north);
    await act(async () => {
      for (const h of [...fake.handlers]) {
        if (h.type === type && !h.layer) h.run({ lngLat: { lng, lat }, point: { x, y: 0 }, originalEvent: { button: 0, target }, preventDefault: () => {} });
      }
    });
  };

  it('dragging a point moves it, and does not pull the line under it as well', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await fire('mousedown', 3000, 0, 0, document.querySelector('.planner-point-end')!);
    await fire('mousemove', 2500, 0, 50);
    expect(document.querySelectorAll('.planner-point-middle')).toHaveLength(0);
    await fire('mouseup', 2500, 0, 50);
    await calm();
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(2);
    expect($('planner-distance')!.textContent).toBe('6.0 km');
  });

  it('a pull that ends over the panel is given up', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await fire('mousedown', 0, 0, 0);
    await fire('mousemove', 0, 600, 50);
    expect(document.querySelectorAll('.planner-point-middle')).toHaveLength(1);
    await act(async () => { window.dispatchEvent(new MouseEvent('mouseup')); });
    expect(document.querySelectorAll('.planner-point-middle')).toHaveLength(0);
    await fire('mousemove', 0, 700, 90); // no button held any more
    await calm();
    expect(document.querySelectorAll('.planner-point-middle')).toHaveLength(0);
    expect($('planner-distance')!.textContent).toBe('6.0 km');
  });

  it('the keyboard takes a point away, but never from behind the help window', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(0, 0);
    await tap(3000, 0);
    const key = async (name: string) => { await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })); }); await calm(); };
    const points = () => document.querySelectorAll('[data-testid="planner-point"]').length;
    await act(async () => { document.querySelector<HTMLElement>('.planner-point-middle')!.click(); });
    await click('planner-to-device');
    await key('Backspace');
    expect(points()).toBe(3);
    await key('Escape');
    await key('Delete');
    expect(points()).toBe(2);
  });

  it('gives the map back as it was: sport and layers', async () => {
    await openMap();
    const trails = () => JSON.stringify(fake.shown['community-trails-line']);
    const mine = () => fake.shown['user-activities-line']?.visibility;
    await click('toggle-explore-mode'); // looking at the heatmap alone
    const before = [trails(), mine()];
    await click('map-draw-btn');
    await click('planner-sport-running');
    expect(($('toggle-explore-mode') as HTMLButtonElement).disabled).toBe(true);
    expect(trails()).toContain('running');
    await click('planner-close');
    expect([trails(), mine()]).toEqual(before);
    expect($('toggle-explore-mode')!.textContent).toContain('🔍 Mode exploration');
    // A heatmap switched off is needed to draw, then off again.
    const heatmap = async () => {
      if (!$('toggle-heatmap')) await click('map-layers-btn'); // the menu closes when drawing starts
      return $('toggle-heatmap')!.querySelector('input')!;
    };
    await click('toggle-explore-mode');
    const box = await heatmap();
    await act(async () => { box.click(); });
    expect((await heatmap()).checked).toBe(false);
    await click('map-draw-btn');
    expect((await heatmap()).checked).toBe(true);
    await click('planner-close');
    expect((await heatmap()).checked).toBe(false);
  });

  it('both heatmaps show the sports that are ticked, and everything again after', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    const shown = () => ['community-trails-line', 'user-activities-line'].map((id) => {
      const filter = fake.shown[id]?.filter as [string, unknown, [string, string[]]] | null | undefined;
      return filter ? filter[2][1] : 'all';
    });
    expect(shown()).toEqual([['mtb', 'offroad', 'gravel'], ['mtb', 'offroad', 'gravel']]);
    await click('planner-sport-mtb'); // ticked at first: a tap takes it off
    expect(shown()).toEqual([['gravel', 'offroad'], ['gravel', 'offroad']]);
    await click('planner-sport-route');
    expect(shown()).toEqual([['road'], ['road']]);
    await click('planner-sport-mtb');
    expect(shown()).toEqual([['mtb', 'offroad'], ['mtb', 'offroad']]);
    await click('planner-close');
    expect(shown()).toEqual(['all', 'all']);
  });

  it('never leaves for the home area once a point is placed', async () => {
    localStorage.setItem('user_id', 'u-1');
    let answer = () => {};
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!String(input).includes('/me/activities')) return real(input, init);
      await new Promise<void>((resolve) => { answer = resolve; }); // a long list of rides
      return json({ type: 'FeatureCollection', features: [0, 1].map((id) => ({
        type: 'Feature', properties: { id: `a-${id}`, sport: 'gravel' },
        geometry: { type: 'LineString', coordinates: [at(90_000, 0), at(91_000, 0)] } })) });
    });
    await openMap('?tracer=1');
    await tap(0, 0);
    await act(async () => { answer(); });
    await calm();
    expect(fake.jumps).toEqual([]);
    // Without a point, the map does open there.
    await leave();
    localStorage.removeItem('cc_planner:new');
    await openMap('?tracer=1');
    await act(async () => { answer(); });
    await calm();
    expect(fake.jumps).toHaveLength(1);
  });

  it('the drawing is found again after a reload', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await leave();
    await openMap('?tracer=1');
    expect($('planner-restored')).not.toBeNull();
    expect($('planner-distance')!.textContent).toBe('6.0 km');
    expect(fake.fits).toHaveLength(0); // in sight already
    await leave();
    // The address says where to look, but the drawing is not there.
    fake.screen.at = { x: 100, y: -9000 };
    await openMap('?tracer=1&lat=48&lon=2&zoom=12');
    expect(fake.fits).toHaveLength(1);
  });

  it('this browser keeps the drawing, not what the screen was doing', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-follow');
    window.dispatchEvent(new Event('pagehide'));
    const { content } = JSON.parse(localStorage.getItem('cc_planner:new')!);
    expect(Object.keys(content).sort()).toEqual(['bikes', 'copiedFrom', 'dirty', 'name', 'plan', 'route', 'sport']);
  });

  it('a tab left open never brings back a drawing that another tab has saved', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm'); // signed out: the email opens another tab…
    expect(localStorage.getItem('cc_planner:new')).not.toBeNull();
    localStorage.removeItem('cc_planner:new'); // …which saves it
    window.dispatchEvent(new Event('pagehide'));
    await leave();
    expect(localStorage.getItem('cc_planner:new')).toBeNull();
  });

  it('signed out: the GPX needs no account, saving asks for an email without losing the drawing', async () => {
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    let file: Blob | null = null;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { file = b; return 'blob:x'; }, revokeObjectURL: () => {} }));
    const name = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { this.dataset.name = this.download; });
    await click('planner-gpx');
    await settle();
    expect(name).toHaveBeenCalledOnce();
    expect((name.mock.contexts[0] as HTMLAnchorElement).download).toBe('Itineraire-de-6-km.gpx');
    name.mockRestore();
    expect((await file!.text()).match(/<trkpt/g)!.length).toBeGreaterThan(200);
    await click('planner-save');
    await type('planner-name', 'Ma boucle');
    await click('planner-save-confirm');
    expect(sent).toEqual([]);
    expect(pushed).toEqual([]); // still on the map, the drawing in sight
    expect($('planner-distance')).not.toBeNull();
    await type('email-login-input', 'toi@exemple.fr');
    await click('email-login-submit');
    expect(sent.map(({ url, body }) => [new URL(url, 'http://x').pathname, body.redirect])).toEqual([['/auth/email/request', '/map?tracer=1']]);
    expect($('email-login-sent')).not.toBeNull();

    // The link opens another tab of this browser: same drawing, same name.
    await leave();
    localStorage.setItem('user_id', 'me');
    await openMap('?tracer=1');
    await click('planner-save');
    expect(($('planner-name') as HTMLInputElement).value).toBe('Ma boucle');
    await click('planner-save-confirm');
    expect(sent.at(-1)).toMatchObject({ method: 'POST', body: { name: 'Ma boucle' } });
  });

  it('signed in: saved as private, then changed in place', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', body: { name: 'Itinéraire de 6 km', visibility: 'private', sport: 'offroad', distance_m: expect.closeTo(6000, -2) } });
    expect(JSON.parse(sent[0].body.waypoints_json)).toHaveLength(2);
    expect($('planner-saved')).not.toBeNull();
    expect(window.location.search).toContain('tracer=r-new');
    expect(localStorage.getItem('cc_planner:new')).toBeNull();
    await tap(3000, 0);
    await tap(2000, 300);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[1]).toMatchObject({ method: 'PUT', url: expect.stringMatching(/\/routes\/r-new$/) });
  });

  it('cleared while it is being saved: the next drawing never replaces the saved one', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    let answer = () => {};
    const { fetch: real } = globalThis;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).endsWith('/routes')) await new Promise<void>((resolve) => { answer = resolve; });
      return real(input, init);
    });
    await act(async () => { $('planner-save-confirm')!.click(); });
    await settle();
    await act(async () => { $('planner-name')!.closest('form')!.querySelectorAll('button')[1].click(); });
    await click('planner-clear');
    await tap(-1000, 0);
    await tap(1000, 0);
    await act(async () => { answer(); });
    await calm();
    expect(window.location.search).toContain('tracer=1');
    expect($('planner-save')).not.toBeNull(); // not saved yet
    vi.stubGlobal('fetch', real);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent.map((s) => s.method)).toEqual(['POST', 'POST']);
  });

  it('signing out leaves nothing of the drawing to the next person', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem('cc_planner:new')).not.toBeNull();
    await click('map-import-btn');
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent!.includes('Se déconnecter'))!.click(); });
    await calm();
    expect(pushed).toEqual(['/?disconnected=1']);
    await leave(); // closing the page does not write it back
    expect(Object.keys(localStorage).filter((key) => key.startsWith('cc_planner'))).toEqual([]);
  });

  it('shows what a tap opened, and the way to a watch once the file is there', async () => {
    const seen: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.dataset.testid); };
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    const hiddenOnPhones = () => $('planner-to-device')!.classList.contains('planner-details');
    expect(hiddenOnPhones()).toBe(true);
    await click('planner-gpx');
    expect(hiddenOnPhones()).toBe(false);
    await click('planner-save');
    await click('planner-save-confirm'); // no account: the email field comes under the details
    expect(seen).toEqual(['planner-save-form', 'planner-login']);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('only what is between the title and the buttons scrolls, whatever is open', async () => {
    const fixed = (...ids: string[]) => ids.forEach((id) => {
      expect($(id), id).not.toBeNull();
      expect($(id)!.closest('[data-testid="planner-body"]'), id).toBeNull();
    });
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    fixed('planner-close');
    await tap(-3000, 0);
    await tap(3000, 0);
    fixed('planner-close', 'planner-save', 'planner-gpx');
    await click('planner-save');
    fixed('planner-close', 'planner-name', 'planner-save-confirm');
    await click('planner-save-confirm');
    fixed('planner-close', 'planner-share', 'planner-gpx');
    await click('planner-share');
    fixed('planner-close', 'route-share-start', 'planner-gpx');
    // Seen above its button, but next after it for the keyboard.
    expect($('planner-share')!.compareDocumentPosition($('route-share-start')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('on a phone a question hides the rest, until the rider goes on drawing', async () => {
    const alone = () => $('planner')!.classList.contains('answering');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    expect(alone()).toBe(false);
    await click('planner-save');
    expect(alone()).toBe(true);
    await click('planner-save-confirm'); // no account: the address is asked next
    expect($('planner-login')).not.toBeNull();
    expect(alone()).toBe(true);
    await click('planner-point'); // selected: what can be done with it must show
    expect($('planner-selected')).not.toBeNull();
    expect(alone()).toBe(false);
    await click('planner-point');
    await tap(3000, 1000);
    await click('planner-undo'); // back to what was drawn when it was asked
    expect(alone()).toBe(false);
    expect($('planner-login')).not.toBeNull();
  });

  it('a point selected takes the place of the share panel', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    await click('planner-share');
    expect($('route-share-panel')).not.toBeNull();
    await click('planner-point');
    expect($('route-share-panel')).toBeNull();
    expect($('planner-selected')).not.toBeNull();
  });

  it('signing in from the toolbar comes back to the drawing', async () => {
    await openMap('?tracer=1');
    await click('map-import-btn');
    expect(pushed).toEqual([`/?redirect=${encodeURIComponent('/map?tracer=1')}`]);
  });

  it('a new drawing after clearing a saved route is kept as a new one', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(window.location.search).toContain('tracer=r-new');
    await click('planner-clear');
    expect(window.location.search).toContain('tracer=1');
    await tap(-1000, 0);
    await tap(1000, 0);
    await leave();
    expect(localStorage.getItem('cc_planner:r-new')).toBeNull();
    await openMap('?tracer=1');
    expect($('planner-distance')!.textContent).toBe('2.0 km');
  });

  it('a route deleted elsewhere can be saved again as a new one', async () => {
    localStorage.setItem('user_id', 'u-1');
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    await tap(2000, 300);
    saveStatus = 404;
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-save-error')!.textContent).toContain('supprimé');
    saveStatus = 201;
    await click('planner-save-confirm');
    expect(sent.map((s) => s.method)).toEqual(['POST', 'PUT', 'POST']);
    expect($('planner-saved')).not.toBeNull();
  });

  it('shares by link what is saved, and only that', async () => {
    localStorage.setItem('user_id', 'u-1');
    const copied = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true });
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    expect($('planner-share')).toBeNull();
    await click('planner-save');
    await click('planner-save-confirm');
    await click('planner-share');
    expect(sent).toHaveLength(1); // opening the panel shares nothing
    await click('route-share-start');
    expect(sent[1]).toEqual({ method: 'PATCH', url: expect.stringMatching(/\/routes\/r-new$/), body: { visibility: 'unlisted' } });
    expect(copied).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('r-new'));
    expect(($('route-share-url') as HTMLInputElement).value).toContain('r-new');

    await tap(1000, -500); // the link does not show this yet
    expect($('planner-share')).toBeNull();
    expect($('route-share-panel')).toBeNull();
    await click('planner-undo');
    await click('planner-save');
    expect($('planner-save-form')!.textContent).toContain('personnes qui ont le lien');
    await click('planner-save-confirm');

    await click('planner-share');
    saveStatus = 500;
    await click('route-share-stop');
    expect($('route-share-url')).not.toBeNull(); // still shared, and it says so
    expect($('planner-share-error')).not.toBeNull();
    saveStatus = 200;
    await click('route-share-stop');
    expect(sent.at(-1)).toMatchObject({ method: 'PATCH', body: { visibility: 'private' } });
    expect($('route-share-start')).not.toBeNull();
    expect($('planner-share-error')).toBeNull();
  });

  it('a session that ran out while drawing: signing in again loses nothing', async () => {
    localStorage.setItem('user_id', 'me');
    saveStatus = 401;
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-login')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('cc_planner:new')!).content.plan.points).toHaveLength(2);
    saveStatus = 201; // signed in again, in the tab the email opened
    await click('planner-login-later');
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-saved')).not.toBeNull();
  });

  it('a refused save says why and keeps the drawing', async () => {
    localStorage.setItem('user_id', 'u-1');
    saveStatus = 409;
    await openMap('?tracer=1');
    await tap(-3000, 0);
    await tap(3000, 0);
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-save-error')!.textContent).toContain('compte est plein');
    expect($('planner-distance')!.textContent).toBe('6.0 km');
  });
});

describe('opening a saved route', () => {
  const saved = (owner: string) => ({
    id: 'r-1', owner_id: owner, name: 'Boucle des vignes', description: 'À faire au printemps', sport: 'mtb', visibility: 'unlisted',
    geometry_geojson: JSON.stringify({ type: 'LineString', coordinates: Array.from({ length: 101 }, (_, i) => [...at(-1000 + 20 * i, 0), 50]) }),
    waypoints_json: JSON.stringify([at(-1000, 0), at(0, 0), at(1000, 0)]),
  });
  beforeEach(() => { localStorage.setItem('user_id', 'u-1'); });

  it('mine: changed in place, and nothing else of it is lost', async () => {
    routes['r-1'] = saved('u-1');
    await openMap('?tracer=r-1');
    expect(document.querySelectorAll('[data-testid="planner-point"]')).toHaveLength(3);
    expect($('planner-save')).toBeNull(); // nothing to save yet
    await click('planner-reverse');
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[0]).toMatchObject({
      method: 'PUT', body: { name: 'Boucle des vignes', sport: 'mtb' } });
    // Left to the server, which keeps them: they may have changed in another tab.
    expect(sent[0].body).not.toHaveProperty('visibility');
    expect(sent[0].body).not.toHaveProperty('description');
  });

  it('opens on the bike it was saved for, even from a drawing kept before the two were told apart', async () => {
    const ticked = () => ['route', 'gravel', 'mtb', 'running'].filter((pill) => $(`planner-sport-${pill}`)!.getAttribute('aria-pressed') === 'true');
    routes['r-1'] = saved('u-1');
    await openMap('?tracer=r-1');
    expect(ticked()).toEqual(['mtb']);
    await click('planner-reverse');
    await leave();
    const kept = JSON.parse(localStorage.getItem('cc_planner:r-1')!);
    delete kept.content.bikes;
    localStorage.setItem('cc_planner:r-1', JSON.stringify(kept));
    await openMap('?tracer=r-1');
    expect($('planner-restored')).not.toBeNull();
    expect(ticked()).toEqual(['mtb']);
    await click('planner-sport-gravel'); // and now for both
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[0]).toMatchObject({ method: 'PUT', body: { sport: 'offroad' } });
  });

  it('mine, with changes kept in this browser: renamed and shared since, it says so', async () => {
    routes['r-1'] = { ...saved('u-1'), visibility: 'private' };
    await openMap('?tracer=r-1');
    await click('planner-reverse');
    await leave();
    routes['r-1'] = { ...saved('u-1'), name: 'Tour du lac' };
    await openMap('?tracer=r-1');
    expect($('planner-restored')).not.toBeNull();
    await click('planner-save');
    expect(($('planner-name') as HTMLInputElement).value).toBe('Tour du lac');
    expect($('planner-save-form')!.textContent).toContain('personnes qui ont le lien');
  });

  it('mine, saved from another tab since: both remain, this one as a copy', async () => {
    routes['r-1'] = { ...saved('u-1'), revision: 'seen' };
    await openMap('?tracer=r-1');
    await click('planner-reverse');
    await leave(); // kept in this browser, with what it started from…
    routes['r-1'] = { ...saved('u-1'), revision: 'elsewhere' };
    await openMap('?tracer=r-1'); // …and not with what the account has now
    const line = drawn();
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[0]).toMatchObject({ method: 'PUT', body: { based_on: 'seen' } });
    expect(routes['r-1'].revision).toBe('elsewhere');
    expect($('planner-save-error')!.textContent).toContain('modifié ailleurs');
    expect(drawn()).toEqual(line);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[1]).toMatchObject({ method: 'POST', body: { name: 'Boucle des vignes (copie)', visibility: 'private', forked_from_id: 'r-1' } });
    expect($('planner-saved')).not.toBeNull();
    expect(routes['r-1'].revision).toBe('elsewhere');
  });

  it('mine, become a copy: kept apart from what another tab keeps for the route', async () => {
    routes['r-1'] = { ...saved('u-1'), revision: 'seen' };
    await openMap('?tracer=r-1');
    await click('planner-reverse');
    routes['r-1'] = { ...saved('u-1'), revision: 'elsewhere' };
    await leave();
    // The other tab, still at work on the route itself.
    const other = JSON.parse(localStorage.getItem('cc_planner:r-1')!);
    other.content.name = 'Dans l’autre onglet';
    await openMap('?tracer=r-1');
    const line = drawn();
    localStorage.setItem('cc_planner:r-1', JSON.stringify(other));
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-save-error')!.textContent).toContain('modifié ailleurs');
    const address = window.location.search;
    await leave();
    expect(JSON.parse(localStorage.getItem('cc_planner:r-1')!)).toEqual(other);

    const nameIn = async (search: string) => {
      await openMap(search);
      expect(drawn()).toEqual(line);
      await click('planner-save');
      const { value } = $('planner-name') as HTMLInputElement;
      await leave();
      return value;
    };
    expect(await nameIn(address)).toBe('Boucle des vignes (copie)');
    expect(await nameIn('?tracer=r-1')).toBe('Dans l’autre onglet');
    localStorage.removeItem('cc_planner:r-1');
    expect(await nameIn('?tracer=r-1')).toBe('Boucle des vignes (copie)');
  });

  it('mine, saved several times from this tab: always in place, shared in between or not', async () => {
    routes['r-1'] = { ...saved('u-1'), visibility: 'private', revision: 'seen' };
    await openMap('?tracer=r-1');
    for (let i = 0; i < 2; i++) {
      await click('planner-reverse');
      await click('planner-save');
      await click('planner-save-confirm');
      await click('planner-share');
      await click(i ? 'route-share-stop' : 'route-share-start');
    }
    expect(sent.map((s) => s.method)).toEqual(['PUT', 'PATCH', 'PUT', 'PATCH']);
    expect($('planner-save-error')).toBeNull();
  });

  it('someone else’s: a private copy of my own', async () => {
    routes['r-1'] = saved('u-2');
    await openMap('?tracer=r-1');
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[0]).toMatchObject({
      method: 'POST', body: { name: 'Boucle des vignes (copie)', visibility: 'private', forked_from_id: 'r-1' } });
  });

  it('someone else’s, without an account: a copy all the same, saved once signed in', async () => {
    localStorage.removeItem('user_id');
    routes['r-1'] = saved('u-2');
    await openMap('?tracer=r-1');
    expect($('planner-share')).toBeNull();
    await click('planner-reverse');
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent).toEqual([]);
    expect($('planner-login')).not.toBeNull();
    const address = window.location.search;
    await leave();
    localStorage.setItem('user_id', 'u-1');
    await openMap(address);
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent[0]).toMatchObject({
      method: 'POST', body: { name: 'Boucle des vignes (copie)', visibility: 'private', forked_from_id: 'r-1' } });
    expect($('planner-saved')).not.toBeNull();
  });

  it('mine, kept in this browser, then another account signs in: a copy, not a dead end', async () => {
    routes['r-1'] = saved('u-1');
    await openMap('?tracer=r-1');
    await click('planner-reverse');
    await leave();
    localStorage.setItem('user_id', 'u-2');
    await openMap('?tracer=r-1');
    await click('planner-save');
    await click('planner-save-confirm');
    expect($('planner-save-error')!.textContent).toContain('autre compte');
    await click('planner-save');
    await click('planner-save-confirm');
    expect(sent.map((s) => s.method)).toEqual(['PUT', 'POST']);
    expect(sent[1].body).toMatchObject({ name: 'Boucle des vignes (copie)', visibility: 'private' });
    expect($('planner-saved')).not.toBeNull();
  });

  it('gone or private: says so', async () => {
    await openMap('?tracer=r-404');
    expect($('planner')!.textContent).toContain('n’existe plus');
  });
});

it('the loop says its length only when it is sure of it', async () => {
  const way = (north: number) => ({ line: [at(-3000, 0), at(-2900, north), at(2900, north), at(3000, 0)], straight: false, off: [] });
  const blank = new PlannerSession(async () => ({ ok: false, failure: 'unavailable' }) as never).getState();
  const [out, other] = [way(0), way(600)];
  const plan = {
    points: [out.line[0], out.line[3]].map((place, id) => ({ id, at: place })), legs: [out], nextId: 2,
    choice: { leg: 0, options: [out, other], picked: 0, sport: 'offroad' } };
  const label = async (now: object) => {
    const props = {
      state: { ...blank, plan, sport: 'offroad', ...now }, facts: { whole: undefined, options: [] },
      opening: 'ready', selected: -1, save: 'idle' } as unknown as PlannerPanelProps;
    const box = document.body.appendChild(document.createElement('div'));
    const panel = createRoot(box);
    await act(async () => { panel.render(<I18nProvider><PlannerPanel {...props} /></I18nProvider>); });
    const buttons = [...box.querySelectorAll('[data-testid="planner-back"]')].map((button) => button.textContent);
    await act(async () => { panel.unmount(); });
    box.remove();
    return buttons;
  };
  expect(await label({})).toEqual(['Faire une boucle · 13.0 km en tout']);
  expect(await label({ busy: true })).toEqual(['Faire une boucle']); // a point on the move: another length soon
  expect(await label({ sport: 'route' })).toEqual(['Faire une boucle']); // to be searched for
  expect(await label({ follow: false })).toEqual(['Faire une boucle']);
});

it('the share of tracks stands out for a road bike, also when it has just tried off-road', async () => {
  const leg = { line: [at(0, 0), at(2000, 0)], straight: false, off: [] };
  const surface = { pct: { paved: 59, unpaved: 27, trail: 14, unknown: 0 }, segments: [], structures: [] };
  const blank = new PlannerSession(async () => ({ ok: false, failure: 'unavailable' }) as never).getState();
  const plan = {
    points: leg.line.map((place, id) => ({ id, at: place })), legs: [leg], nextId: 2, choice: { leg: 0, options: [leg, leg], picked: 0 } };
  const weight = async (sport: 'route' | 'offroad', sportBefore: 'route' | 'running' | null) => {
    const props = {
      state: { ...blank, plan, sport, sportBefore }, facts: { whole: undefined, options: [{ relief: null, surface }, undefined] },
      opening: 'ready', selected: -1, save: 'idle' } as unknown as PlannerPanelProps;
    const box = document.body.appendChild(document.createElement('div'));
    const panel = createRoot(box);
    await act(async () => { panel.render(<I18nProvider><PlannerPanel {...props} /></I18nProvider>); });
    const share = [...box.querySelectorAll<HTMLElement>('[data-testid="planner-option-0"] span')].find((el) => el.textContent!.includes('41'))!;
    const { fontWeight } = share.style;
    await act(async () => { panel.unmount(); });
    box.remove();
    return fontWeight;
  };
  expect(await weight('route', null)).toBe('700');
  expect(await weight('offroad', 'route')).toBe('700');
  expect(await weight('offroad', 'running')).toBe('');
  expect(await weight('offroad', null)).toBe('');
});
