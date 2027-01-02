/**
 * "Ma heatmap" vs "Heatmap commune" (beta request): a rider
 * must be able to superpose HIS traces on the community heatmap and tell the
 * paths he rode from the paths others rode.
 *
 * Two map-side invariants, driven through the REAL addMapSourcesAndLayers:
 *   1. the user's traces are painted in ONE colour (MY_TRACES_COLOR, blue) —
 *      not the per-sport colours that clashed with the community ramp;
 *   2. every user-trace layer is added AFTER every community layer, i.e. drawn
 *      ON TOP when both are visible.
 * Plus the community heatmap itself, as /map really builds it: thin lines only,
 * no blurred `heatmap` density layer (2026-11-15).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { addMapSourcesAndLayers } from '@/lib/init-map-layers';
import { MY_TRACES_COLOR, ROUTE_COLOR, ROUTE_EDGE_COLOR, SPORT_COLORS } from '@/lib/constants';
import { MY_COLOR_CHOICES } from '@/lib/heatmap-appearance';
import { HEAT_RAMP_STOPS, LINE_BLUR_RAMP, LINE_CRISP_MINZOOM } from '@/lib/community-heatmap-layers';
import { DFCI_MIN_ZOOM } from '@/lib/routing-style';

interface LayerSpec {
  id: string; type?: string; source?: string; 'source-layer'?: string;
  minzoom?: number; paint?: Record<string, unknown>;
}

function makeMap() {
  const layers: LayerSpec[] = [];
  const m = {
    layers,
    addSource: () => {},
    addLayer: (spec: LayerSpec) => { layers.push(spec); },
    addImage: () => {},
    hasImage: () => false,
    getSource: () => undefined,
    on: () => {},
  };
  return m;
}

function installBrowserGlobals() {
  const g = globalThis as Record<string, unknown>;
  const ctx = {
    scale: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {},
    getImageData: () => ({ data: new Uint8ClampedArray(0) }),
  };
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  g.window = { devicePixelRatio: 1, location: { origin: 'http://localhost:3787' } };
  g.fetch = () => Promise.reject(new Error('offline in tests'));
}

/** How far apart two colours look (CIE76): under 20, a thin line of one passes for the other. */
function lookApart(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.9505, 0.2126 * r + 0.7152 * g + 0.0722 * bl, (0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.089]
      .map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116));
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(...p.map((v, i) => v - q[i]));
}

const USER_TRACE_LAYERS = ['user-activities-glow', 'user-activities-line', 'user-activities-hit'];

describe('/map — "Ma heatmap" layers vs the community heatmap', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installBrowserGlobals();
  });
  afterEach(() => {
    warnSpy.mockRestore();
    const g = globalThis as Record<string, unknown>;
    delete g.document;
    delete g.window;
    delete g.fetch;
  });

  it('paints the user glow + line in the single cyan MY_TRACES_COLOR (not per sport)', () => {
    const m = makeMap();
    addMapSourcesAndLayers(m);

    for (const id of ['user-activities-glow', 'user-activities-line']) {
      const spec = m.layers.find((l) => l.id === id);
      expect(spec, `${id} must be added`).toBeDefined();
      // A literal colour, not a ['get', 'color'] per-feature (per-sport) expression.
      expect(spec!.paint!['line-color']).toBe(MY_TRACES_COLOR);
    }
    expect(MY_TRACES_COLOR).toBe('#1447e6');
  });

  it('the cyan is distinct from every community ramp stop and every sport colour', () => {
    const ramp = HEAT_RAMP_STOPS.map(([, c]) => c.toLowerCase());
    expect(ramp).not.toContain(MY_TRACES_COLOR.toLowerCase());
    expect(Object.values(SPORT_COLORS).map((c) => c.toLowerCase())).not.toContain(MY_TRACES_COLOR.toLowerCase());
  });

  it('an itinerary looks like neither heatmap, whatever colour the rider gave to theirs', () => {
    for (const color of [...MY_COLOR_CHOICES, ...HEAT_RAMP_STOPS.map(([, c]) => c)]) {
      expect(lookApart(ROUTE_COLOR, color), color).toBeGreaterThan(60);
    }
    const m = makeMap();
    addMapSourcesAndLayers(m);
    const color = (id: string) => m.layers.find((l) => l.id === id)!.paint!['line-color'];
    expect(color('viewed-route-line')).toBe(ROUTE_COLOR); // not the sport's: on the road, it is a blue
    expect(color('viewed-route-inner-casing')).toBe(ROUTE_EDGE_COLOR);
  });

  it('adds every user-trace layer AFTER every community layer (drawn on top)', () => {
    const m = makeMap();
    addMapSourcesAndLayers(m);
    const ids = m.layers.map((l) => l.id);

    const communityIdx = m.layers
      .map((l, i) => (l.source === 'community-trails' ? i : -1))
      .filter((i) => i >= 0);
    // Guard against a vacuous pass: the community block must have run.
    expect(communityIdx.length).toBeGreaterThan(0);
    const lastCommunity = Math.max(...communityIdx);

    for (const id of USER_TRACE_LAYERS) {
      const idx = ids.indexOf(id);
      expect(idx, `${id} must be added`).toBeGreaterThanOrEqual(0);
      expect(idx, `${id} must be above the community heatmap`).toBeGreaterThan(lastCommunity);
    }
  });

  // Lisibilité (2026-11-15, prod Montpellier): up to z13 the blurred density
  // layer drew a 10–16 px pink halo around every trace (a solid mat at z9).
  // FAILS on the old wiring, which added a `heatmap` over `heat_points`.
  it('draws the community heatmap as thin lines only — no blurred `heatmap` layer', () => {
    const m = makeMap();
    addMapSourcesAndLayers(m);
    const community = m.layers.filter((l) => l.source === 'community-trails');
    expect(community.length).toBeGreaterThan(0); // the block ran
    expect(community.filter((l) => l.type === 'heatmap')).toEqual([]);
    expect(community.some((l) => l['source-layer'] === 'heat_points')).toBe(false);
    expect(m.layers.some((l) => l.id === 'community-trails-heat')).toBe(false);
    const line = community.find((l) => l.id === 'community-trails-line');
    expect(line?.type).toBe('line');
    expect(line?.['source-layer']).toBe('trails');
    expect(line?.minzoom).toBe(LINE_CRISP_MINZOOM);
    // No halo at regional zoom: the only blur is the street-zoom bundle merge
    // (LINE_BLUR_RAMP), which is 0 up to z13 whatever the bundle size.
    expect(line?.paint?.['line-blur']).toEqual(LINE_BLUR_RAMP);
    expect((LINE_BLUR_RAMP as unknown[]).slice(0, 5)).toEqual(['interpolate', ['linear'], ['zoom'], 13, 0]);
    expect(line?.paint?.['line-color']).toEqual(['interpolate', ['linear'], ['get', 'heat_score'],
      ...HEAT_RAMP_STOPS.flatMap(([pos, color]) => [pos, color])]);
  });

  // Beta feedback: at z6–z9 the dense DFCI network rendered as solid red blobs
  // over whole regions, drowning the heatmap. Every DFCI layer starts at z10.
  it('hides every DFCI layer below DFCI_MIN_ZOOM (no red blobs at wide zoom)', () => {
    const m = makeMap();
    addMapSourcesAndLayers(m);
    const dfci = m.layers.filter((l) => l.source === 'dfci-trails');
    expect(dfci.map((l) => l.id).sort()).toEqual(['dfci-trails-casing', 'dfci-trails-label', 'dfci-trails-line']);
    expect(DFCI_MIN_ZOOM).toBeGreaterThanOrEqual(10);
    for (const l of dfci) expect(l.minzoom, `${l.id} minzoom`).toBe(DFCI_MIN_ZOOM);
  });
});
