// @vitest-environment jsdom
/**
 * "Mes itinéraires": find, edit, share and delete one's routes. Drives the REAL
 * page (cards, share panel, translations) against a small in-memory API that
 * answers as the backend does; only `fetch`, the clipboard and the share sheet
 * are faked.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/me/routes' }));

import MeRoutesPage from '@/app/me/routes/page';
import { I18nProvider } from '@/lib/i18n';
import type { MyRoute } from '@/lib/my-routes';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now(); // once: routes of the same age keep their order
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

let db: MyRoute[];
let calls: { method: string; path: string; body: unknown }[];
/** Set to make the next write fail: a status, or 'offline'. */
let refuse: number | 'offline' | null;
let listStatus: number;
/** The pointer of the heatmap build. */
let build: Record<string, string>;

const route = (over: Partial<MyRoute> = {}): MyRoute => ({
  id: 'r-1', name: 'Boucle des vignes', sport: 'gravel', visibility: 'private', status: 'published',
  distance_m: 12_300, elevation_gain_m: 250, surface_pct: '{"gravel": 60, "asphalt": 40}', created_at: ago(3), ...over,
});

async function api(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  const path = url.pathname;
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (path.endsWith('/heatmap-display.json')) return json(build);
  if (path === '/me/routes') {
    return listStatus === 200 ? json(db.filter((r) => !r.deleted_at || url.searchParams.get('include_deleted') === 'true')) : json({ detail: 'x' }, listStatus);
  }
  calls.push({ method, path, body });
  if (refuse === 'offline') throw new TypeError('Failed to fetch');
  if (refuse) return json({ detail: 'refused' }, refuse);
  const [, , id, action] = path.split('/');
  const found = db.find((r) => r.id === id)!;
  if (method === 'PATCH') Object.assign(found, body);
  else if (method === 'DELETE') { found.deleted_at = new Date().toISOString(); return json(null, 204); }
  else if (action === 'restore') found.deleted_at = null;
  else if (action === 'fork') {
    const copy = { ...found, id: 'r-copy', name: body.name, visibility: 'private' as const, forked_from_id: id, created_at: new Date().toISOString() };
    db.push(copy);
    return json(copy, 201);
  }
  return json(found);
}

let container: HTMLDivElement;
let root: Root | null = null;
const $ = (id: string, inside: ParentNode = container) => inside.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const cards = () => [...container.querySelectorAll<HTMLElement>('[data-testid="me-routes-list"] [data-testid="route-card"]')];
const names = () => cards().map((c) => c.querySelector('h2')?.textContent?.replace(/^\S+ /, ''));
const click = (el: HTMLElement | null | undefined) => act(async () => { if (!el) throw new Error('missing'); el.click(); });
async function type(el: HTMLElement | null, value: string) {
  const input = el as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

async function open() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><MeRoutesPage /></I18nProvider>));
}

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('user_id', 'u-1');
  db = [route()];
  calls = [];
  refuse = null;
  listStatus = 200;
  build = { latest_url: 'https://tiles.test/a.pmtiles', network_url: 'https://tiles.test/network.bin' };
  globalThis.fetch = vi.fn(api) as unknown as typeof fetch;
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as typeof window.matchMedia;
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true, writable: true });
});
afterEach(() => { act(() => root?.unmount()); root = null; container.remove(); });

describe('/me/routes', () => {
  it('leads from a route to the map, the editor and its GPX', async () => {
    await open();
    const [card] = cards();
    expect(card.textContent).toContain('Boucle des vignes');
    expect(card.textContent).toContain('12.3 km');
    expect(card.textContent).toContain('60% gravel, 40% asphalte');
    expect($('route-card-visibility')?.textContent).toContain('Privé');
    expect(card.querySelector('a[href="/map?route=r-1"]')?.textContent).toBe('Ouvrir sur la carte');
    expect($('route-card-edit')?.getAttribute('href')).toBe('/map?tracer=r-1');
    expect($('route-card-gpx')?.getAttribute('href')).toMatch(/\/routes\/r-1\/gpx$/);
    expect($('me-routes-draw')?.getAttribute('href')).toBe('/map?tracer=1');
  });

  it('names the ground, as the editor saves it and as older routes have it', async () => {
    db = [
      route({ id: 'new', surface_pct: '{"paved": 62, "unpaved": 30, "trail": 5, "unknown": 3}' }),
      route({ id: 'trail', surface_pct: '{"paved": 0, "unpaved": 10, "trail": 90, "unknown": 0}' }),
      route({ id: 'old', surface_pct: '{"asphalt": 85.5, "dirt": 14.5}' }),
      route({ id: 'none', surface_pct: null }),
      route({ id: 'broken', surface_pct: '{' }),
    ];
    await open();
    const ground = () => cards().map((c) => c.querySelector('[data-testid="route-card-surface"]')?.textContent);
    expect(ground()).toEqual(['62% goudron, 30% chemin', 'sentier', 'asphalte', undefined, undefined]);
    act(() => root!.unmount());
    container.remove();
    localStorage.setItem('ct_locale', 'en');
    await open();
    expect(ground()).toEqual(['62% tarmac, 30% unpaved', 'path', 'asphalt', undefined, undefined]);
  });

  it('offers to draw the first route when there is none', async () => {
    db = [];
    await open();
    expect($('me-routes-draw', $('me-routes-empty')!)?.getAttribute('href')).toBe('/map?tracer=1');
  });

  it('does not offer to draw while the heatmap has no network to follow', async () => {
    db = [];
    build = { latest_url: 'https://tiles.test/a.pmtiles' };
    await open();
    expect($('me-routes-empty')).not.toBeNull();
    expect($('me-routes-draw')).toBeNull();
    expect($('me-routes-empty')!.textContent).not.toContain('Dessine');
  });

  it('asks to sign in, and comes back here afterwards', async () => {
    localStorage.clear();
    await open();
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(asked.filter((url) => !url.includes('heatmap-display.json'))).toEqual([]);
    act(() => root!.unmount());
    container.remove();
    localStorage.setItem('user_id', 'u-1'); // the browser remembers, the session is over
    listStatus = 401;
    await open();
    // On this page: the home page would take that session for a valid one, and show no form.
    await type($('email-login-input', $('me-routes-signed-out')!), 'toi@exemple.fr');
    await click($('email-login-submit'));
    expect(calls).toEqual([{ method: 'POST', path: expect.stringMatching(/\/auth\/email\/request$/), body: expect.objectContaining({ redirect: '/me/routes' }) }]);
  });

  it('says when the list could not be loaded, and tries again', async () => {
    listStatus = 500;
    await open();
    expect($('me-routes-error')?.textContent).toContain('n’ont pas pu être chargés');
    expect($('me-routes-empty')).toBeNull(); // "you have no route" would be a lie
    listStatus = 200;
    await click($('me-routes-error')?.querySelector('button'));
    expect(names()).toEqual(['Boucle des vignes']);
  });

  it('renames', async () => {
    await open();
    await click($('route-card-more'));
    await click($('route-card-rename'));
    expect(($('route-card-name-input') as HTMLInputElement).value).toBe('Boucle des vignes');
    await type($('route-card-name-input'), '   ');
    expect(($('route-card-name-save') as HTMLButtonElement).disabled).toBe(true);
    await type($('route-card-name-input'), '  Tour du lac ');
    await click($('route-card-name-save'));
    expect(calls).toEqual([{ method: 'PATCH', path: '/routes/r-1', body: { name: 'Tour du lac' } }]);
    expect(names()).toEqual(['Tour du lac']);
  });

  it('keeps the name being typed when saving it fails', async () => {
    await open();
    await click($('route-card-more'));
    await click($('route-card-rename'));
    await type($('route-card-name-input'), 'Tour du lac');
    refuse = 'offline';
    await click($('route-card-name-save'));
    expect($('route-card-error')?.textContent).toContain('Pas de réponse du serveur');
    expect(($('route-card-name-input') as HTMLInputElement).value).toBe('Tour du lac');
  });

  it('duplicates, shows the copy first and leads to editing it', async () => {
    db.push(route({ id: 'r-2', name: 'Autre', created_at: ago(1) }));
    await open();
    const card = cards().find((c) => c.textContent?.includes('Boucle des vignes'))!;
    await click($('route-card-more', card));
    await click($('route-card-duplicate', card));
    expect(names()).toEqual(['Boucle des vignes (copie)', 'Autre', 'Boucle des vignes']);
    expect($('route-card-copied')?.querySelector('a')?.getAttribute('href')).toBe('/map?tracer=r-copy');
  });

  describe('deleting', () => {
    it('is undone from the same place', async () => {
      db.push(route({ id: 'r-2', name: 'Autre', created_at: ago(1) }));
      await open();
      const card = cards()[1];
      await click($('route-card-more', card));
      await click($('route-card-delete', card));
      expect(db[0].deleted_at).toBeTruthy();
      expect(cards()[1].textContent).toContain('« Boucle des vignes » est dans la corbeille');
      expect(document.activeElement).toBe($('route-card-restore', cards()[1]));
      await click($('route-card-restore', cards()[1]));
      expect(db[0].deleted_at).toBeNull();
      expect(names()).toEqual(['Autre', 'Boucle des vignes']);
    });

    it('leaves the route in the recycle bin on the next visit, until its 30 days are over', async () => {
      db = [route({ deleted_at: ago(2) }), route({ id: 'r-old', name: 'Trop tard', deleted_at: ago(31) })];
      await open();
      expect($('me-routes-empty')).not.toBeNull();
      expect($('me-routes-trash')?.textContent).toContain('Corbeille (1)');
      expect($('me-routes-trash')?.textContent).not.toContain('Trop tard');
      await click($('route-card-restore', $('me-routes-trash')!));
      expect(names()).toEqual(['Boucle des vignes']);
      expect($('me-routes-trash')).toBeNull();
    });
  });

  describe('sharing', () => {
    it('warns, makes the link work, copies it, and takes it back', async () => {
      await open();
      await click($('route-card-share'));
      expect($('route-share-panel')?.textContent).toContain('EN ENTIER, départ et arrivée compris');
      expect($('route-share-url')).toBeNull(); // no link that would not work
      await click($('route-share-start'));
      expect(db[0].visibility).toBe('unlisted');
      expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^https?:\/\/[^/]+\/share\/r-1$/));
      expect($('route-share-copy')?.textContent).toContain('Lien copié');
      expect(document.activeElement).toBe($('route-share-copy')); // the button used is gone
      expect($('route-card-visibility')?.textContent).toContain('Partagé par lien');
      expect($('route-share-panel')?.textContent).toContain('EN ENTIER');
      await click($('route-share-stop'));
      expect(db[0].visibility).toBe('private');
      expect($('route-share-panel')?.textContent).toContain('le lien ne marche plus');
      expect($('route-card-visibility')?.textContent).toContain('Privé');
    });

    it('opens the share sheet of the phone, and survives it being closed', async () => {
      const share = vi.fn(async () => { throw new DOMException('closed', 'AbortError'); });
      Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
      await open();
      await click($('route-card-share'));
      await click($('route-share-start'));
      expect(share).toHaveBeenCalledWith({ title: 'Boucle des vignes', url: expect.stringMatching(/\/share\/r-1$/) });
      expect($('route-card-error')).toBeNull();
      await click($('route-share-send'));
      expect(share).toHaveBeenCalledTimes(2);
    });

    it('shows the link when the browser refuses to copy it', async () => {
      writeText.mockRejectedValue(new Error('denied'));
      await open();
      await click($('route-card-share'));
      await click($('route-share-start'));
      expect(($('route-share-url') as HTMLInputElement).value).toMatch(/\/share\/r-1$/);
      expect($('route-share-panel')?.textContent).toContain('n’a pas été copié');
    });

    it('neither copies nor announces a link the server refused to open', async () => {
      await open();
      await click($('route-card-share'));
      refuse = 500;
      await click($('route-share-start'));
      expect(writeText).not.toHaveBeenCalled();
      expect($('route-card-error')?.textContent).toContain('Ça n’a pas marché');
      expect($('route-card-visibility')?.textContent).toContain('Privé');
      expect($('route-share-url')).toBeNull();
    });

    it('says that a public route is public, and lets it be withdrawn', async () => {
      db = [route({ visibility: 'public' })];
      await open();
      expect($('route-card-visibility')?.textContent).toContain('Public');
      await click($('route-card-share'));
      expect($('route-share-panel')?.textContent).toContain('tout le monde le voit sur la carte');
      await click($('route-share-unlist'));
      expect(db[0].visibility).toBe('unlisted');
      await click($('route-share-stop'));
      expect(db[0].visibility).toBe('private');
      expect(calls.some((c) => (c.body as MyRoute)?.visibility === 'public')).toBe(false);
    });
  });

  it.each([
    ['offline', 'Pas de réponse du serveur'],
    [401, 'Ta session a expiré'],
    [404, 'n’existe plus'],
    [409, 'Ton compte est plein'],
    [500, 'Ça n’a pas marché'],
  ] as const)('a refused action (%s) shows why, and changes nothing', async (status, message) => {
    db.push(route({ id: 'r-del', name: 'Jetée', deleted_at: ago(1) }));
    await open();
    const [card] = cards();
    await click($('route-card-more', card));
    refuse = status;
    for (const button of ['route-card-delete', 'route-card-duplicate']) {
      await click($(button, card));
      expect($('route-card-error', card)?.textContent).toContain(message);
    }
    expect(names()).toEqual(['Boucle des vignes']);
    const trash = $('me-routes-trash')!;
    await click($('route-card-restore', trash));
    expect($('route-card-error', trash)?.textContent).toContain(message);
    expect(trash.textContent).toContain('Jetée');
  });

  it('filters and sorts a long list, and only a long one', async () => {
    await open();
    expect($('me-routes-filters')).toBeNull();
    act(() => root!.unmount());
    container.remove();
    db = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => route({
      id, name: `Sortie ${id}`, sport: i < 2 ? 'mtb' : 'road', distance_m: 1000 * (i + 1), created_at: ago(i + 1),
      last_accessed_at: id === 'e' ? ago(0) : null,
    }));
    await open();
    expect(names().map((n) => n?.at(-1))).toEqual(['e', 'a', 'b', 'c', 'd', 'f']);
    const [sport, sort] = [...$('me-routes-filters')!.querySelectorAll('select')];
    await type(sort, 'distance');
    expect(names().map((n) => n?.at(-1))).toEqual(['f', 'e', 'd', 'c', 'b', 'a']);
    await type(sport, 'mtb');
    expect(names().map((n) => n?.at(-1))).toEqual(['b', 'a']);
    await type($('me-routes-search'), 'SORTIE A');
    expect(names()).toEqual(['Sortie a']);
    await type($('me-routes-search'), 'zzz');
    expect(container.textContent).toContain('Aucun itinéraire ne correspond');
  });

  it('speaks English', async () => {
    localStorage.setItem('ct_locale', 'en');
    await open();
    await click($('route-card-share'));
    expect($('route-share-panel')?.textContent).toContain('The WHOLE track is shown, start and finish included');
    expect(cards()[0].textContent).toContain('60% gravel, 40% asphalt');
    expect(cards()[0].textContent).not.toMatch(/asphalte|Partager|Modifier/);
  });
});
