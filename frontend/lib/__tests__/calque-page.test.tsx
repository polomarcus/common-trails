// @vitest-environment jsdom
/**
 * /calque — REAL page + I18nProvider (next/link and TopNav faked).
 *
 * The calque is the XYZ overlay pasted into gpx.studio. The page must:
 *  - offer the bike calque (all cycling sports in one layer) and select it by
 *    default, so one layer is enough to plan a ride;
 *  - tell the user to enter max zoom 14 — the tiles exist up to the zoom a
 *    route is traced at (the page used to say 12, the old cap);
 *  - switch the URL to a single sport on demand, and copy what it shows.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('@/components/TopNav', () => ({ default: () => null }));

import CalquePage from '@/app/calque/page';
import { I18nProvider } from '@/lib/i18n';
import { CALQUE_KEYS, CALQUE_MAX_ZOOM, DEFAULT_CALQUE, calqueTileUrl } from '@/lib/calque';
import fr from '@/lib/translations/fr';
import en from '@/lib/translations/en';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const BIKE_URL = 'https://chemins-communs.fr/tiles/raster-bike/{z}/{x}/{y}.png';

describe('calque constants', () => {
  it('default calque is bike, tiles go to z14', () => {
    expect(DEFAULT_CALQUE).toBe('bike');
    expect(CALQUE_MAX_ZOOM).toBe(14);
    expect(calqueTileUrl()).toBe(BIKE_URL);
    expect(calqueTileUrl('mtb')).toBe('https://chemins-communs.fr/tiles/raster-mtb/{z}/{x}/{y}.png');
    // Mirrors the backend _CALQUE_SPORTS.
    expect([...CALQUE_KEYS].sort()).toEqual(['bike', 'gravel', 'mtb', 'offroad', 'road', 'running']);
  });

  it('no text still announces the old zoom-12 cap', () => {
    for (const dict of [fr, en] as Record<string, string>[]) {
      expect(dict['calque.noteZoom']).toContain('14');
      expect(dict['calque.noteZoom']).not.toContain('12');
      expect(dict['home.calque.intro']).toContain('14');
    }
  });
});

describe('CalquePage', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
  });

  function render() {
    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(I18nProvider, null, React.createElement(CalquePage)));
    });
  }
  const chip = (key: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="calque-sport-${key}"]`)!;

  it('selects the bike calque by default and asks for max zoom 14', () => {
    render();
    expect(chip('bike').getAttribute('aria-pressed')).toBe('true');
    expect(chip('road').getAttribute('aria-pressed')).toBe('false');
    // The URL shown in the copy box (split around the highlighted template).
    expect(container.querySelector('code')!.textContent).toBe(BIKE_URL);
    // The faux gpx.studio panel: URL field + max zoom field.
    const fields = [...container.querySelectorAll('span')].map((s) => s.textContent);
    expect(fields).toContain(BIKE_URL);
    expect(fields).toContain('14');
    expect(fields).not.toContain('12');
  });

  it('offers every calque and switches the URL to one sport', () => {
    render();
    for (const key of CALQUE_KEYS) expect(chip(key)).not.toBeNull();
    act(() => chip('gravel').click());
    expect(chip('gravel').getAttribute('aria-pressed')).toBe('true');
    expect(chip('bike').getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('code')!.textContent).toBe(
      'https://chemins-communs.fr/tiles/raster-gravel/{z}/{x}/{y}.png',
    );
  });

  it('copies the URL it shows', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render();
    const copy = [...container.querySelectorAll('button')].find(
      (b) => !b.dataset.testid?.startsWith('calque-sport-'),
    )!;
    await act(async () => { copy.click(); });
    expect(writeText).toHaveBeenCalledWith(BIKE_URL);
  });
});
