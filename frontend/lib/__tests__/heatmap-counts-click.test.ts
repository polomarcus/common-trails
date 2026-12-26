/**
 * The counts of a heatmap path ("3 contributeurs · 7 passages") were shown on
 * hover only, or on click once "Explorer la heatmap" was switched on. A phone
 * has no hover: a visitor tapping a line got nothing. A click now opens the
 * counts in every mode, except on one of the rider's own traces, where it
 * keeps selecting that trace.
 *
 * Driven through the REAL wireMapEventHandlers.
 */
import { describe, it, expect, vi } from 'vitest';
import { wireMapEventHandlers } from '@/lib/init-map-layers';
import { sportLabel } from '@/lib/sport-label';

type Handler = (e: unknown) => void;

function makeMap(hitsByLayer: Record<string, unknown[]>) {
  const handlers: Record<string, Handler[]> = {};
  const m = {
    on: (event: string, a: string | Handler, b?: Handler) => {
      const key = typeof a === 'string' ? `${event}:${a}` : event;
      (handlers[key] ||= []).push((typeof a === 'string' ? b : a) as Handler);
    },
    project: () => ({ x: 120, y: 80 }),
    queryRenderedFeatures: (_pt: unknown, opts: { layers: string[] }) =>
      opts.layers.flatMap((id) => hitsByLayer[id] || []),
    getCanvas: () => ({ style: {} }),
    getLayer: () => ({}),
    fire: (key: string, e: unknown) => (handlers[key] || []).forEach((h) => h(e)),
  };
  return m;
}

const HEAT_FEATURE = {
  properties: { sport: 'road', user_count: 3, pass_count: 7 },
  geometry: { coordinates: [[2.1, 46.2], [2.11, 46.21]] },
};

function wire(hitsByLayer: Record<string, unknown[]>, exploreMode: boolean) {
  const m = makeMap(hitsByLayer);
  const setters = {
    setTracePopup: vi.fn(), setSelectedActivity: vi.fn(),
    setHeatmapPopup: vi.fn(), setHeatHover: vi.fn(),
  };
  wireMapEventHandlers(
    m,
    {
      popupHideTimerRef: { current: null },
      exploreModeRef: { current: exploreMode },
      activitiesRef: { current: [] },
    },
    setters,
  );
  const click = () => {
    const e = { features: [HEAT_FEATURE], lngLat: { lng: 2.1, lat: 46.2 }, point: { x: 120, y: 80 } };
    if ((hitsByLayer['community-trails-hit'] || []).length) m.fire('click:community-trails-hit', e);
    m.fire('click', e);
  };
  return { setters, click, m };
}

describe('/map — click on a heatmap path', () => {
  it('opens the counts outside explore mode (the only way on a phone)', () => {
    const { setters, click } = wire({ 'community-trails-hit': [HEAT_FEATURE] }, false);
    click();
    const opened = setters.setHeatmapPopup.mock.calls.map(([v]) => v).filter(Boolean);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ sport: 'road', userCount: 3, passCount: 7 });
    // …and nothing closed it in the same click.
    expect(setters.setHeatmapPopup.mock.calls.at(-1)![0]).not.toBeNull();
  });

  it('still opens them in explore mode', () => {
    const { setters, click } = wire({ 'community-trails-hit': [HEAT_FEATURE] }, true);
    click();
    expect(setters.setHeatmapPopup.mock.calls.at(-1)![0]).toMatchObject({ userCount: 3 });
  });

  it("leaves a click on the rider's own trace to the trace selection", () => {
    const { setters, click } = wire(
      { 'community-trails-hit': [HEAT_FEATURE], 'user-activities-hit': [{ properties: { id: 1 } }] },
      false,
    );
    click();
    expect(setters.setHeatmapPopup.mock.calls.every(([v]) => v === null)).toBe(true);
    expect(setters.setSelectedActivity).not.toHaveBeenCalledWith(null);
  });

  it('closes the counts on a click off the heatmap, in both modes', () => {
    for (const explore of [false, true]) {
      const { setters, click } = wire({}, explore);
      click();
      expect(setters.setHeatmapPopup).toHaveBeenLastCalledWith(null);
    }
  });
});

describe('/map — the counts popup follows nothing', () => {
  it.each(['dragstart', 'zoomstart'])('closes when the map moves under it (%s)', (ev) => {
    const { setters, click, m } = wire({ 'community-trails-hit': [HEAT_FEATURE] }, false);
    click();
    m.fire(ev, {});
    expect(setters.setHeatmapPopup).toHaveBeenLastCalledWith(null);
  });
});

describe('sportLabel', () => {
  const t = (key: string) => ({ 'sport.road': 'Route', 'sport.mtb': 'VTT' } as Record<string, string>)[key] ?? key;

  it('names a known sport in the rider language, not the raw tile value', () => {
    expect(sportLabel('road', t)).toBe('Route');
    expect(sportLabel('mtb', t)).toBe('VTT');
  });

  it('shows an unknown value as it is, never a translation key', () => {
    expect(sportLabel('kayak', t)).toBe('kayak');
    expect(sportLabel('', t)).toBe('');
  });
});
