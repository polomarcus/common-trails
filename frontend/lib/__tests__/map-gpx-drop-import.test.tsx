// @vitest-environment jsdom
/**
 * A .gpx dropped on /map, then "Importer". The page used to rebuild a GPX from
 * the preview's [lon, lat] pairs: dates and elevations were lost, the server
 * stored the ride undated — never on the community heatmap — and the panel
 * still said "✓ Importé". Drives the REAL page (drop, sport, import button);
 * only the MapLibre canvas and the network are faked. Synthetic traces.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push, replace: () => {} }), usePathname: () => '/map' }));
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}));

import MapPage from '@/app/map/page';
import { I18nProvider } from '@/lib/i18n';
import { CONTRIBUTION_CONSENT_VERSION } from '@/lib/strava-archive-consent';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const RIDE = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="synthetic" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Boucle &amp; test</name><trkseg>
    <trkpt lat="0.0000001" lon="0.0"><ele>101.5</ele><time>2024-03-02T07:30:00Z</time></trkpt>
    <trkpt lat="0.001" lon="0.0"><ele>112.25</ele><time>2024-03-02T07:30:10Z</time></trkpt>
    <trkpt lat="0.002" lon="0.0"><ele>108</ele><time>2024-03-02T07:30:20Z</time></trkpt>
  </trkseg></trk>
</gpx>
`;
const PLANNED = RIDE.replace(/<time>[^<]*<\/time>/g, '');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const accepted = (over: Record<string, unknown> = {}) => json({
  activity_id: 'a-1', status: 'processing', name: 'x', distance_m: 222, elevation_gain_m: 11,
  cells_indexed: 1, edges_indexed: 0, heatmap_status: 'queued', undated: false, ...over,
}, 202);

let container: HTMLDivElement;
let root: Root | null = null;
let uploads: FormData[];
let answer: () => Response | Promise<Response>;
const $ = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const readText = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});

async function dropFile(content: string, name = 'Sortie du matin.GPX') {
  const file = new File([content], name, { type: 'application/gpx+xml' });
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
  await act(async () => { $('map-drop-zone')!.dispatchEvent(drop); });
  await settle();
}

async function dropAndImport(content: string) {
  await dropFile(content);
  await act(async () => { $('gpx-drop-sport-gravel')!.click(); });
  await act(async () => { $('gpx-drop-import')!.click(); });
  await settle();
}

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('user_id', 'u');
  nav.push.mockClear();
  uploads = [];
  answer = () => accepted();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/gpx/upload')) {
      uploads.push(init!.body as FormData);
      return answer();
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  window.history.replaceState(null, '', '/map');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><MapPage /></I18nProvider>));
  await settle();
});
afterEach(() => { act(() => root?.unmount()); root = null; container.remove(); });

describe('/map — import of a dropped .gpx', () => {
  it('sends the file as dropped: its dates, its elevations, every byte', async () => {
    await dropAndImport(RIDE);
    expect(uploads).toHaveLength(1);
    const sent = uploads[0].get('file') as File;
    const body = await readText(sent);
    expect(body.match(/<time>[^<]*<\/time>/g)).toEqual([
      '<time>2024-03-02T07:30:00Z</time>', '<time>2024-03-02T07:30:10Z</time>', '<time>2024-03-02T07:30:20Z</time>',
    ]);
    expect(body.match(/<ele>[^<]*<\/ele>/g)).toEqual(['<ele>101.5</ele>', '<ele>112.25</ele>', '<ele>108</ele>']);
    expect(body).toBe(RIDE);
    expect(sent.name).toBe('Sortie du matin.GPX');
  });

  it('keeps the chosen sport and the consent fields', async () => {
    await dropAndImport(RIDE);
    const form = uploads[0];
    expect(form.get('sport')).toBe('gravel');
    expect(form.get('contribute_heatmap')).toBe('true');
    expect(form.get('consent_version')).toBe(CONTRIBUTION_CONSENT_VERSION);
    expect(form.get('locale')).toBe('fr');
  });

  // The recorded consent used to be a text the panel never showed.
  it.each(['fr', 'en'])('records as consent the very text shown above the button (%s)', async (locale) => {
    if (locale === 'en') {
      act(() => root!.unmount());
      localStorage.setItem('ct_locale', 'en');
      root = createRoot(container);
      await act(async () => root!.render(<I18nProvider><MapPage /></I18nProvider>));
      await settle();
    }
    await dropFile(RIDE);
    const shown = $('gpx-drop-consent')!;
    const text = shown.textContent!;
    expect(text).toContain('ODbL');
    expect(text).toMatch(locale === 'fr' ? /licence commerciale/ : /commercial licence/);
    // Read before the click: it comes first in the panel, and nothing hides it.
    expect(shown.compareDocumentPosition($('gpx-drop-import')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => { $('gpx-drop-sport-gravel')!.click(); });
    await act(async () => { $('gpx-drop-import')!.click(); });
    await settle();
    expect(uploads[0].get('consent_text')).toBe(text);
    expect(uploads[0].get('locale')).toBe(locale);
  });

  it('confirms a dated ride, then closes the panel', async () => {
    await dropAndImport(RIDE);
    expect($('gpx-drop-import')!.textContent).toBe('✓ Importé');
    expect($('gpx-drop-undated')).toBeNull();
    await settle(1900);
    expect($('gpx-drop-import')).toBeNull();
  });

  it('says an undated file is not on the common map, and leaves the message up', async () => {
    answer = () => accepted({ status: 'created', heatmap_status: 'skipped', undated: true });
    await dropAndImport(PLANNED);
    expect($('gpx-drop-undated')!.textContent).toContain('n’apparaît pas sur la carte commune');
    expect(container.textContent).not.toContain('✓ Importé');
    expect($('gpx-drop-import')).toBeNull(); // nothing left to send
    await settle(1900);
    expect($('gpx-drop-undated')).not.toBeNull();
  });

  // The row already stored may be public or private, whatever THIS file's date
  // says (a consent refused then, a date found in an archive): promise neither.
  it.each([true, false])('says a duplicate is already there, nothing more (undated: %s)', async (undated) => {
    answer = () => accepted({ status: 'already_exists', heatmap_status: 'skipped', undated });
    await dropAndImport(RIDE);
    expect($('gpx-drop-duplicate')!.textContent).toContain('Déjà importée');
    expect($('gpx-drop-undated')).toBeNull();
    expect(container.textContent).not.toContain('✓ Importé');
  });

  // The answer of the first file used to be shown on the second one, which then
  // looked imported (or was closed by the first one's timer) without being sent.
  it.each([true, false])('keeps the answer of one file off the next one (undated: %s)', async (undated) => {
    let reply = (_: Response) => {};
    answer = () => new Promise<Response>((r) => { reply = r; });
    await dropAndImport(PLANNED);
    await dropFile(RIDE);
    await act(async () => reply(accepted({ undated })));
    await settle(1900);
    expect($('gpx-drop-undated')).toBeNull();
    expect($('gpx-drop-import')?.textContent).toBe('Importer');
    expect(uploads).toHaveLength(1);
  });

  // The original file can be refused for reasons the rebuilt one never met:
  // retrying would not help, so say what is wrong.
  it.each<[number, unknown, string]>([
    [422, { code: 'GPX_TYPE_OUT_OF_SCOPE', message: 'x', track_type: 'virtual_ride' }, 'hors périmètre'],
    [422, 'GPX parse error: invalid or corrupted file', 'illisible'],
    [413, 'GPX file too large (max 25 MB)', 'trop dense'],
    [500, 'boom', 'réessaie'],
  ])('explains a refusal (%s)', async (status, detail, expected) => {
    answer = () => json({ detail }, status);
    await dropAndImport(RIDE);
    expect($('gpx-drop-error')!.textContent).toContain(expected);
  });
});
