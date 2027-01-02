// @vitest-environment jsdom
/**
 * `/map?route=<id>` is where every shared route link lands (`/share/<id>`, the
 * public routes list, "Mes itinéraires"). Nothing on /map read the parameter:
 * the visitor got the generic map, with no route and no word about it. Drives
 * the REAL page (map layers, sync hook, card); only the MapLibre canvas is faked.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => {
  const sources: Record<string, { data: any; setData: (d: any) => void }> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  const layers: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  const fits: unknown[] = [];
  const jumps: unknown[] = [];
  const own: Record<string, unknown> = {
    addSource: (id: string, spec: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      sources[id] = { ...spec, data: spec.data, setData(d: unknown) { this.data = d; } };
    },
    getSource: (id: string) => sources[id],
    addLayer: (spec: { id: string }) => { layers[spec.id] = spec; },
    getLayer: (id: string) => layers[id],
    getStyle: () => ({ layers: Object.values(layers) }),
    fitBounds: (b: unknown) => { fits.push(b); },
    jumpTo: (o: unknown) => { jumps.push(o); },
    getBounds: () => ({ getSouthWest: () => ({ lng: 0, lat: 40 }), getNorthEast: () => ({ lng: 10, lat: 50 }) }),
    getCenter: () => ({ lng: 3, lat: 43 }),
    getZoom: () => 8,
    getCanvas: () => ({ style: {} }),
    queryRenderedFeatures: () => [],
    hasImage: () => true,
  };
  // Any other MapLibre method exists and does nothing.
  const map = new Proxy(own, { get: (o, k: string) => (k in o ? o[k] : () => undefined) });
  return { sources, layers, fits, jumps, map };
});

vi.mock('next/dynamic', () => ({
  default: () => function FakeMap({ onMapReady }: { onMapReady: (m: unknown) => void }) {
    React.useEffect(() => { onMapReady(fake.map); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/map' }));
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('@/lib/maplibre', () => ({
  loadMaplibre: async () => ({
    Marker: class { setLngLat() { return this; } addTo() { return this; } remove() {} },
    Popup: class {},
  }),
}));

import MapPage from '@/app/map/page';
import { I18nProvider } from '@/lib/i18n';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ID = 'r-1';
const LINE = [[3, 43, 10], [3.05, 43.05, 60], [3.1, 43.1, 30]];
const detail = (over: Record<string, unknown> = {}) => ({
  id: ID, name: 'Boucle des vignes', description: null, sport: 'gravel', visibility: 'public',
  distance_m: 12_300, elevation_gain_m: 50,
  geometry_geojson: JSON.stringify({ type: 'LineString', coordinates: LINE }), ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let container: HTMLDivElement;
let root: Root | null = null;
let route: () => Response | Promise<Response>;
let rides: () => Response | Promise<Response>;
let patch: (body: Record<string, unknown>) => Response;
/** What was sent to change the route, in order. */
let patches: Record<string, unknown>[];
const $ = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function openMap(search: string, historyState: unknown = null) {
  window.history.replaceState(historyState, '', `/map${search}`);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><MapPage /></I18nProvider>));
  await settle();
}

beforeEach(() => {
  for (const store of [fake.sources, fake.layers]) for (const k of Object.keys(store)) delete store[k];
  fake.fits.length = 0;
  fake.jumps.length = 0;
  localStorage.clear();
  route = () => json(detail());
  rides = () => json({ type: 'FeatureCollection', features: [] });
  patches = [];
  patch = (body) => json({ ...detail(), ...body });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH' && url.endsWith(`/routes/${ID}`)) {
      patches.push(JSON.parse(String(init.body)));
      return patch(patches.at(-1)!);
    }
    if (url.endsWith(`/routes/${ID}`)) return route();
    if (url.includes('/me/activities?')) return rides();
    if (url.includes('/routes?visibility=public')) return json([{ ...detail(), center: [3.05, 43.05] }]);
    return json({}, 404);
  }) as unknown as typeof fetch;
});
afterEach(() => { act(() => root?.unmount()); root = null; container.remove(); });

describe('/map?route=<id>', () => {
  it('draws the route, frames it and says what it is', async () => {
    await openMap(`?route=${ID}`);
    const drawn = fake.sources['viewed-route'].data.features;
    expect(drawn).toHaveLength(1);
    expect(drawn[0].geometry).toEqual({ type: 'LineString', coordinates: LINE });
    expect(fake.layers['viewed-route-line']).toBeTruthy();
    expect(fake.fits).toEqual([[[3, 43], [3.1, 43.1]]]);
    expect($('shared-route-card')?.textContent).toContain('Boucle des vignes');
    expect($('shared-route-card')?.textContent).toContain('12.3 km');
  });

  it('offers the GPX, gpx.studio and the link to send', async () => {
    await openMap(`?route=${ID}`);
    expect($('shared-route-gpx')?.getAttribute('href')).toMatch(new RegExp(`/routes/${ID}/gpx$`));
    const studio = new URL($('shared-route-gpx-studio')!.getAttribute('href')!);
    expect(studio.origin + studio.pathname).toBe('https://gpx.studio/app');
    const [file] = JSON.parse(studio.searchParams.get('files')!);
    // Absolute (fetched from gpx.studio's own page), on the open-CORS address.
    expect(file).toMatch(new RegExp(`^https?://[^/]+/share/${ID}/route\\.gpx$`));

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () => $('shared-route-copy')!.click());
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^https?://[^/]+/share/${ID}$`)));
    expect($('shared-route-copy')?.textContent).toContain('Lien copié');
  });

  it('keeps a private route off the addresses other people cannot open', async () => {
    route = () => json(detail({ visibility: 'private' }));
    await openMap(`?route=${ID}`);
    expect($('shared-route-gpx')).not.toBeNull();
    expect($('shared-route-gpx-studio')).toBeNull();
    expect($('shared-route-copy')).toBeNull();
    expect($('shared-route-private')?.textContent).toBe('Itinéraire privé : toi seul peux l’ouvrir.');
  });

  it('lets its owner share a private route from the card, then stop, without moving the map', async () => {
    localStorage.setItem('user_id', 'u-1');
    route = () => json(detail({ owner_id: 'u-1', visibility: 'private' }));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openMap(`?route=${ID}`);
    // Layers the rider switched back on: sharing must not hide them again.
    const cycling = () => {
      if (!$('toggle-waymarked-cycling')) act(() => $('map-layers-btn')!.click());
      const el = $('toggle-waymarked-cycling')!;
      return (el instanceof HTMLInputElement ? el : el.querySelector('input')) as HTMLInputElement;
    };
    const box = cycling();
    act(() => box.click());

    expect($('route-share-panel')).toBeNull();
    act(() => $('shared-route-share')!.click());
    expect($('route-share-panel')?.textContent).toContain('EN ENTIER, départ et arrivée compris');
    expect(patches).toEqual([]); // opening the panel shares nothing
    await act(async () => $('route-share-start')!.click());
    expect(patches).toEqual([{ visibility: 'unlisted' }]);
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^https?://[^/]+/share/${ID}$`)));
    expect($('shared-route-private')).toBeNull();
    expect($('shared-route-gpx-studio')).not.toBeNull();

    await act(async () => $('route-share-stop')!.click());
    expect(patches).toEqual([{ visibility: 'unlisted' }, { visibility: 'private' }]);
    expect($('shared-route-private')).not.toBeNull();
    expect($('shared-route-gpx-studio')).toBeNull();

    expect(fake.fits).toHaveLength(1);
    expect(cycling().checked).toBe(true);
  });

  it('says why sharing failed, and leaves the route private', async () => {
    localStorage.setItem('user_id', 'u-1');
    route = () => json(detail({ owner_id: 'u-1', visibility: 'private' }));
    patch = () => json({}, 500);
    await openMap(`?route=${ID}`);
    act(() => $('shared-route-share')!.click());
    await act(async () => $('route-share-start')!.click());
    expect($('shared-route-share-error')?.textContent).toBeTruthy();
    expect($('route-share-url')).toBeNull();
    expect($('shared-route-private')).not.toBeNull();
  });

  it('offers sharing to the owner only', async () => {
    localStorage.setItem('user_id', 'u-2');
    route = () => json(detail({ owner_id: 'u-1', visibility: 'unlisted' }));
    await openMap(`?route=${ID}`);
    expect($('shared-route-copy')).not.toBeNull();
    expect($('shared-route-share')).toBeNull();
  });

  it('offers its owner to edit it, and anyone else to adapt a copy', async () => {
    route = () => json(detail({ owner_id: 'u-1' }));
    for (const [visitor, label] of [[null, 'Copier et adapter'], ['u-2', 'Copier et adapter'], ['u-1', 'Modifier']]) {
      if (visitor) localStorage.setItem('user_id', visitor);
      await openMap(`?route=${ID}`);
      expect($('shared-route-edit')?.textContent).toBe(label);
      expect($('shared-route-edit')?.getAttribute('href')).toBe(`/map?tracer=${ID}`);
      act(() => root!.unmount());
      container.remove();
    }
    const asked = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(`/routes/${ID}`));
    expect(asked).toHaveLength(3); // the route itself, once per visit: nothing more to know who it is
  });

  it('says so when the route is gone or private, and offers a retry on a failure', async () => {
    route = () => json({ detail: 'Route not found' }, 404);
    await openMap(`?route=${ID}`);
    expect($('shared-route-notice')?.textContent).toContain('n’existe plus');
    act(() => root!.unmount());
    container.remove();

    route = () => json({}, 500);
    await openMap(`?route=${ID}`);
    expect($('shared-route-notice')?.textContent).toContain('n’a pas pu être chargé');
    route = () => json(detail());
    await act(async () => $('shared-route-notice')!.querySelectorAll('button')[1].click());
    await settle();
    expect($('shared-route-card')).not.toBeNull();
  });

  it('closing clears the map and the address', async () => {
    await openMap(`?route=${ID}&lat=43&lon=3&zoom=9`);
    act(() => $('shared-route-close')!.click());
    expect($('shared-route-card')).toBeNull();
    expect(fake.sources['viewed-route'].data.features).toHaveLength(0);
    expect(window.location.search).toBe('?lat=43&lon=3&zoom=9');
  });

  it('opens a route of the public list in place (same page: nothing remounts)', async () => {
    await openMap('');
    expect($('shared-route-card')).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); }); // the panel reads the bounds
    const chip = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('🗺️ 1'));
    act(() => chip!.click());
    const link = container.querySelector<HTMLAnchorElement>(`a[href="/map?route=${ID}"]`)!;
    await act(async () => link.click());
    await settle();
    expect($('shared-route-card')).not.toBeNull();
    expect(window.location.search).toBe(`?route=${ID}`);
  });

  it('does not leave another route of the list highlighted under the card', async () => {
    let answer = (_: Response) => {};
    route = () => new Promise<Response>((r) => { answer = r; });
    await openMap('');
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    act(() => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('🗺️ 1'))!.click());
    const link = container.querySelector<HTMLAnchorElement>(`a[href="/map?route=${ID}"]`)!;
    await act(async () => link.click());
    // The pointer is over a row when the answer folds the list away: no mouseleave.
    act(() => { link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(fake.sources['public-routes-highlight'].data.features).toHaveLength(1);
    await act(async () => answer(json(detail())));
    await settle();
    expect($('shared-route-card')).not.toBeNull();
    expect(fake.sources['public-routes-highlight'].data.features).toHaveLength(0);
  });

  it('stays on the route when the rider’s own rides arrive after it', async () => {
    localStorage.setItem('user_id', 'u');
    let answer = (_: Response) => {};
    rides = () => new Promise<Response>((r) => { answer = r; });
    await openMap(`?route=${ID}`);
    expect(fake.fits).toHaveLength(1);
    const ride = (id: string) => ({
      type: 'Feature', properties: { id, name: 'Sortie', sport: 'road' },
      geometry: { type: 'LineString', coordinates: [[1, 48], [1.1, 48.1]] },
    });
    await act(async () => answer(json({ type: 'FeatureCollection', features: ['a', 'b', 'c'].map(ride) })));
    await settle();
    expect(fake.sources['user-activities'].data.features).toHaveLength(3); // they did load
    expect(fake.jumps).toEqual([]);
    expect(fake.fits).toHaveLength(1);
  });

  it('keeps the history entry Next wrote: without it the Back button does nothing', async () => {
    const entry = { __NA: true, tree: 'map' };
    await openMap(`?route=${ID}`, entry);
    expect($('shared-route-card')).not.toBeNull();
    expect(window.history.state).toEqual(entry);
  });

  it('keeps the overlays switched on while the route is open', async () => {
    localStorage.setItem('cc_waymarked', JSON.stringify({ hiking: true, cycling: false, mtb: false }));
    await openMap(`?route=${ID}`);
    act(() => container.querySelector<HTMLElement>('[data-testid="map-layers-btn"]')!.click());
    const box = (id: string) => {
      const el = $(id)!;
      return (el instanceof HTMLInputElement ? el : el.querySelector('input')) as HTMLInputElement;
    };
    expect(box('toggle-heatmap').checked).toBe(false); // hidden by the route
    act(() => box('toggle-waymarked-cycling').click());
    expect(JSON.parse(localStorage.getItem('cc_waymarked')!)).toEqual({ hiking: true, cycling: true, mtb: false });
    act(() => $('shared-route-close')!.click());
    expect(box('toggle-heatmap').checked).toBe(true);
    expect(box('toggle-waymarked-cycling').checked).toBe(true);
    expect(box('toggle-waymarked-hiking').checked).toBe(true);
  });

  it('leaving from a shared link does not lose the rider’s overlays', async () => {
    localStorage.setItem('cc_waymarked', JSON.stringify({ hiking: false, cycling: true, mtb: false }));
    await openMap(`?route=${ID}`);
    expect(JSON.parse(localStorage.getItem('cc_waymarked')!)).toMatchObject({ cycling: true });
  });
});
