// @vitest-environment jsdom
/**
 * /calque — REAL page + I18nProvider (next/link and TopNav faked).
 *
 * The calque is the heatmap pasted as an overlay into a route planner. The
 * page must:
 *  - show what you get (a preview) before the steps;
 *  - offer the bike calque (all cycling sports in one layer), selected by default;
 *  - give each tool ITS address and ITS steps: gpx.studio takes the MapLibre
 *    style, VisuGPX a `title;url` line of raster tiles, other apps the raster
 *    template — with the labels the tools really show (the old page quoted
 *    menus and a "Save" button that do not exist, and a max zoom of 12);
 *  - copy exactly the address it shows.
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
import {
  CALQUE_KEYS, DEFAULT_CALQUE, calqueStyleUrl, calqueTileUrl, calqueVisuGpxLine,
} from '@/lib/calque';
import fr from '@/lib/translations/fr';
import en from '@/lib/translations/en';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const BIKE_STYLE = 'https://chemins-communs.fr/tiles/calque/bike/style.json';
const BIKE_PNG = 'https://chemins-communs.fr/tiles/raster-bike/{z}/{x}/{y}.png';

describe('calque addresses', () => {
  it('default calque is bike; one address per kind of tool', () => {
    expect(DEFAULT_CALQUE).toBe('bike');
    expect(calqueStyleUrl()).toBe(BIKE_STYLE);
    expect(calqueTileUrl()).toBe(BIKE_PNG);
    expect(calqueVisuGpxLine()).toBe(`Chemins Communs;${BIKE_PNG}`);
    expect(calqueStyleUrl('mtb')).toBe('https://chemins-communs.fr/tiles/calque/mtb/style.json');
    expect(calqueTileUrl('mtb')).toBe('https://chemins-communs.fr/tiles/raster-mtb/{z}/{x}/{y}.png');
    // Mirrors the backend _CALQUE_SPORTS.
    expect([...CALQUE_KEYS].sort()).toEqual(['bike', 'gravel', 'mtb', 'offroad', 'road', 'running']);
  });
});

describe('calque texts quote the tools as they are', () => {
  const calqueText = (dict: Record<string, string>) =>
    Object.entries(dict)
      .filter(([k]) => k.startsWith('calque.') || k.startsWith('home.calque.') || k.startsWith('export.calque.'))
      .map(([, v]) => v).join('\n');

  it('French: gpx.studio\'s real French labels, VisuGPX\'s real labels', () => {
    const text = calqueText(fr as Record<string, string>);
    for (const label of ['« Réglages »', '« Couches de la carte… »', '« Couches personnalisées »',
      '« Surcouche »', '« Créer la couche »', '« Surcouches »', '« Cartes supplémentaires »']) {
      expect(text).toContain(label);
    }
    // What the old tutorial said and gpx.studio never shows.
    for (const wrong of ['Map Layers', 'Custom layers', 'Enregistrer »', 'Superposition', 'Ajouter la couche']) {
      expect(text).not.toContain(wrong);
    }
  });

  it('English: gpx.studio\'s real English labels', () => {
    const text = calqueText(en as Record<string, string>);
    for (const label of ['“Settings”', '“Map layers...”', '“Custom layers”', '“Overlay”', '“Create layer”', '“Overlays”']) {
      expect(text).toContain(label);
    }
    expect(text).not.toContain('“Save”');
  });

  it('no text still announces a zoom-12 cap', () => {
    for (const dict of [fr, en] as Record<string, string>[]) {
      expect(calqueText(dict)).not.toMatch(/\b12\b/);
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
  const byId = <E extends HTMLElement = HTMLElement>(id: string) =>
    container.querySelector<E>(`[data-testid="${id}"]`);
  const shownUrl = () => container.querySelector('code')!.textContent;

  it('shows the preview before the steps', () => {
    render();
    const img = byId<HTMLImageElement>('calque-preview')!;
    expect(img.getAttribute('src')).toBe('/calque-apercu.jpg');
    expect(img.getAttribute('alt')).toBeTruthy();
    const steps = byId('calque-tool-gpxstudio')!;
    expect(img.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('defaults to gpx.studio + bike: the MapLibre style, layer type Surcouche, no zoom to change', () => {
    render();
    expect(byId('calque-sport-bike')!.getAttribute('aria-pressed')).toBe('true');
    expect(byId('calque-tool-pick-gpxstudio')!.getAttribute('aria-pressed')).toBe('true');
    expect(shownUrl()).toBe(BIKE_STYLE);
    const panel = [...byId('calque-tool-gpxstudio')!.querySelectorAll('span')].map((s) => s.textContent);
    expect(panel).toContain(BIKE_STYLE); // the URL(s) field of the faux panel
    expect(panel).toContain('URL(s)');
    expect(panel).toContain('Type de couche');
    expect(panel.some((v) => v?.includes('Surcouche'))).toBe(true);
    expect(panel).not.toContain('12');
    expect(byId('calque-tool-visugpx')).toBeNull();
  });

  it('VisuGPX gets a `title;url` line of raster tiles and its own steps', () => {
    render();
    act(() => byId('calque-tool-pick-visugpx')!.click());
    expect(byId('calque-tool-gpxstudio')).toBeNull();
    expect(shownUrl()).toBe(`Chemins Communs;${BIKE_PNG}`);
    expect(byId('calque-tool-visugpx')!.textContent).toContain('Cartes supplémentaires');
  });

  it('another app gets the raster template; the sport switches every address', () => {
    render();
    act(() => byId('calque-tool-pick-other')!.click());
    expect(shownUrl()).toBe(BIKE_PNG);
    act(() => byId('calque-sport-gravel')!.click());
    expect(shownUrl()).toBe('https://chemins-communs.fr/tiles/raster-gravel/{z}/{x}/{y}.png');
    expect(byId('calque-tool-other')!.textContent).toContain('/tiles/calque/gravel/style.json');
    act(() => byId('calque-tool-pick-gpxstudio')!.click());
    expect(shownUrl()).toBe('https://chemins-communs.fr/tiles/calque/gravel/style.json');
    for (const key of CALQUE_KEYS) expect(byId(`calque-sport-${key}`)).not.toBeNull();
  });

  it('copies the address it shows', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render();
    await act(async () => { byId('calque-copy')!.click(); });
    expect(writeText).toHaveBeenLastCalledWith(BIKE_STYLE);
    act(() => byId('calque-tool-pick-visugpx')!.click());
    await act(async () => { byId('calque-copy')!.click(); });
    expect(writeText).toHaveBeenLastCalledWith(`Chemins Communs;${BIKE_PNG}`);
  });
});
