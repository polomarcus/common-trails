import { ROUTE_COLOR, ROUTE_EDGE_COLOR } from '@/lib/constants';
import { loadMaplibre } from '@/lib/maplibre';
import { isLoop, nearestOn, planPieces, type Plan } from '@/lib/planner/plan';
import type { LngLat } from '@/lib/planner/types';

// Draws the plan on the map and turns gestures into edits. A finger and a mouse
// do the same things: tap = add a point, tap the line = a point on it, drag a
// point = move it. A mouse can also pull the line directly.

export interface PlannerGestures {
  onAppend: (at: LngLat, reach: number) => void;
  onInsert: (at: LngLat) => void;
  onMove: (id: number, at: LngLat, reach: number) => void;
  onPull: (from: LngLat, to: LngLat, reach: number) => void;
  onPick: (option: number) => void;
  onSelect: (id: number) => void;
}

const SOURCE = 'planner';
const OPTIONS_SOURCE = 'planner-options';
const OFF_TRACE_COLOR = '#b45309';
/** Pixels around the finger that still count as touching the line. */
const TOUCH_PX = 12;
/** A mouse that moved less than this has clicked. */
const DRAG_PX = 4;

const LAYERS = ['planner-options-casing', 'planner-options-line', 'planner-casing', 'planner-line', 'planner-off'];

/* eslint-disable @typescript-eslint/no-explicit-any */

const collection = (features: unknown[]) => ({ type: 'FeatureCollection', features });
const lineFeature = (coordinates: LngLat[], properties: Record<string, unknown>) => (
  { type: 'Feature', geometry: { type: 'LineString', coordinates }, properties });

const EDGE_PX = 40;

/** Room to keep free around a line: the settings cover the left of a wide screen, the rest its bottom. */
function roomFor(map: DOMRect, panels: DOMRect[]) {
  const wide = (panel: DOMRect) => panel.width > map.width * 0.7;
  const most = (sizes: number[]) => Math.max(0, ...sizes);
  return {
    top: EDGE_PX, right: EDGE_PX,
    bottom: EDGE_PX + Math.min(most(panels.filter(wide).map((panel) => map.bottom - panel.top)), map.height - 4 * EDGE_PX),
    left: EDGE_PX + most(panels.filter((panel) => !wide(panel)).map((panel) => panel.right - map.left)),
  };
}

export class PlannerMapView {
  private markers = new Map<number, { marker: any; element: HTMLButtonElement }>();
  private plan: Plan | null = null;
  private selected: number | null = null;
  private maplibre: any = null;
  private cleanups: (() => void)[] = [];
  private closed = false;
  /** The gesture just ended was a drag: the click that follows is not one. */
  private ignoreClickUntil = 0;

  constructor(
    private readonly map: any,
    private readonly gestures: PlannerGestures,
    private readonly labelOf: (index: number, count: number) => string,
  ) {
    this.addLayers();
    const on = (type: string, handler: (e: any) => void) => {
      map.on(type, handler);
      this.cleanups.push(() => map.off(type, handler));
    };
    on('click', this.onClick);
    on('mousedown', this.onMouseDown);
    on('mousemove', this.onHover);
    // Two quick points are two points, not a zoom.
    map.doubleClickZoom?.disable();
    this.cleanups.push(() => map.doubleClickZoom?.enable());
    map.getCanvas().style.cursor = 'crosshair';
    this.cleanups.push(() => { map.getCanvas().style.cursor = ''; });
    void loadMaplibre().then((maplibre) => {
      if (this.closed) return;
      this.maplibre = maplibre;
      if (this.plan) this.drawMarkers(this.plan);
    });
  }

  private addLayers(): void {
    const { map } = this;
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    if (!map.getSource(OPTIONS_SOURCE)) map.addSource(OPTIONS_SOURCE, { type: 'geojson', data: collection([]) });
    if (!map.getSource(SOURCE)) map.addSource(SOURCE, { type: 'geojson', data: collection([]) });
    const add = (id: string, source: string, paint: object, filter?: unknown[]) => {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source, layout: round, paint, ...(filter ? { filter } : {}) });
    };
    add('planner-options-casing', OPTIONS_SOURCE, { 'line-color': '#fff', 'line-width': 6.5, 'line-opacity': 0.7 });
    add('planner-options-line', OPTIONS_SOURCE, { 'line-color': '#6b7a99', 'line-width': 4 });
    // Off the traces, brown dashes: they read on white only.
    add('planner-casing', SOURCE, { 'line-color': ['case', ['get', 'onTrace'], ROUTE_EDGE_COLOR, '#fff'], 'line-width': 9, 'line-opacity': 0.95 });
    add('planner-line', SOURCE, { 'line-color': ROUTE_COLOR, 'line-width': 5 }, ['==', ['get', 'onTrace'], true]);
    add('planner-off', SOURCE, { 'line-color': OFF_TRACE_COLOR, 'line-width': 4, 'line-dasharray': [1, 2] },
      ['==', ['get', 'onTrace'], false]);
  }

  draw(plan: Plan, selected: number | null = null): void {
    this.plan = plan;
    this.selected = selected;
    const { map } = this;
    map.getSource(SOURCE)?.setData(collection(
      planPieces(plan.legs).map((piece) => lineFeature(piece.line, { onTrace: piece.onTrace }))));
    const { choice } = plan;
    map.getSource(OPTIONS_SOURCE)?.setData(collection((choice?.options ?? []).flatMap((leg, option) => (
      option === choice!.picked ? [] : [lineFeature(leg.line, { option })]))));
    this.drawMarkers(plan);
  }

  /** Puts the points back where the plan has them: a move may have been refused. */
  settle(): void { if (this.plan) this.drawMarkers(this.plan); }

  private drawMarkers(plan: Plan): void {
    if (!this.maplibre) return;
    // The two ends of a loop are one place: one marker, the start.
    const points = isLoop(plan) ? plan.points.slice(0, -1) : plan.points;
    const ids = new Set(points.map((p) => p.id));
    for (const [id, { marker }] of this.markers) {
      if (!ids.has(id)) { marker.remove(); this.markers.delete(id); }
    }
    const count = plan.points.length;
    points.forEach((point, index) => {
      let entry = this.markers.get(point.id);
      if (!entry) {
        const element = document.createElement('button');
        element.type = 'button';
        element.addEventListener('click', (e) => { e.stopPropagation(); this.gestures.onSelect(point.id); });
        const marker = new this.maplibre.Marker({ element, draggable: true }).setLngLat(point.at).addTo(this.map);
        marker.on('dragend', () => {
          const { lng, lat } = marker.getLngLat();
          this.ignoreClickUntil = Date.now() + 300;
          this.gestures.onMove(point.id, [lng, lat], this.reach());
        });
        entry = { marker, element };
        this.markers.set(point.id, entry);
      }
      entry.marker.setLngLat(point.at);
      const role = index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle';
      // The library's own classes on this element place it: only ours change.
      entry.element.classList.remove('planner-point-start', 'planner-point-middle', 'planner-point-end');
      entry.element.classList.add('planner-point', `planner-point-${role}`);
      entry.element.classList.toggle('planner-point-selected', point.id === this.selected);
      entry.element.setAttribute('aria-pressed', String(point.id === this.selected));
      entry.element.dataset.testid = 'planner-point';
      entry.element.setAttribute('aria-label', this.labelOf(index, count));
      entry.element.title = this.labelOf(index, count);
      entry.element.style.zIndex = index === 0 ? '3' : '2';
    });
  }

  private metresPerPixel(): number {
    return (40_075_016 * Math.cos((this.map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom());
  }

  /** Metres under a finger, at the current zoom. */
  private reach(): number {
    return Math.min(400, Math.max(60, 18 * this.metresPerPixel()));
  }

  /**
   * What is under the finger: the drawing, one of the other ways, or nothing. Read
   * in the plan and not on the canvas: a quick tap comes before the line is painted.
   */
  private under({ lng, lat }: { lng: number; lat: number }, px = TOUCH_PX): 'line' | { option: number } | null {
    if (!this.plan) return null;
    const { legs, choice } = this.plan;
    const near = px * this.metresPerPixel();
    const away = (lines: LngLat[][]) => nearestOn(lines, [lng, lat])?.metres ?? Infinity;
    if (away(legs.map((leg) => leg.line)) <= near) return 'line';
    let best: { option: number } | null = null;
    let least = near;
    choice?.options.forEach((leg, option) => {
      const metres = away([leg.line]);
      if (metres <= least) { least = metres; best = { option }; }
    });
    return best;
  }

  /** Shows these lines whole, beside the panel, unless the map shows them already: all of them, or just a part. */
  reveal(lines: LngLat[][], { unless = 'all', animate = true }: { unless?: 'all' | 'part'; animate?: boolean } = {}): void {
    const points = lines.flat();
    const frame = this.map.getContainer()?.getBoundingClientRect();
    if (points.length < 2 || !frame) return;
    const [lons, lats] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const box = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
    // The head is as wide as what is under it, and at its top.
    const panels = [...document.querySelectorAll('.planner-head, .planner-dock')].map((panel) => panel.getBoundingClientRect());
    const padding = roomFor(frame, panels.filter((panel) => panel.height));
    const inSight = (place: number[]) => {
      const { x, y } = this.map.project(place);
      return x >= padding.left - EDGE_PX && x <= frame.width - padding.right + EDGE_PX
        && y >= padding.top - EDGE_PX && y <= frame.height - padding.bottom + EDGE_PX;
    };
    if (unless === 'all' ? box.every(inSight) : points.some(inSight)) return;
    this.map.fitBounds(box, { padding, maxZoom: 15, animate });
  }

  private onClick = (e: any): void => {
    if (Date.now() < this.ignoreClickUntil) return;
    const at: LngLat = [e.lngLat.lng, e.lngLat.lat];
    const under = this.under(e.lngLat);
    if (under === 'line') this.gestures.onInsert(at);
    else if (under) this.gestures.onPick(under.option);
    else this.gestures.onAppend(at, this.reach());
  };

  private onHover = (e: any): void => {
    const under = this.under(e.lngLat, 6);
    this.map.getCanvas().style.cursor = under === 'line' ? 'grab' : under ? 'pointer' : 'crosshair';
  };

  /** Mouse only: pull the line to make it go somewhere else. */
  private onMouseDown = (e: any): void => {
    if (e.originalEvent?.button !== 0 || this.under(e.lngLat, 6) !== 'line') return;
    // The map also hears the press on a point, which lies on the line: the point moves by itself.
    if ((e.originalEvent.target as Element | null)?.closest?.('.planner-point')) return;
    e.preventDefault(); // the map stays still
    const from: LngLat = [e.lngLat.lng, e.lngLat.lat];
    let ghost: any = null;
    const move = (ev: any) => {
      if (!ghost && Math.hypot(ev.point.x - e.point.x, ev.point.y - e.point.y) < DRAG_PX) return;
      if (!ghost && this.maplibre) {
        const element = document.createElement('div');
        element.className = 'planner-point planner-point-middle';
        ghost = new this.maplibre.Marker({ element }).setLngLat(ev.lngLat).addTo(this.map);
      }
      ghost?.setLngLat(ev.lngLat);
    };
    const stop = (ev?: any) => {
      this.map.off('mousemove', move);
      this.map.off('mouseup', up);
      window.removeEventListener('mouseup', leave);
      if (!ghost) return;
      ghost.remove();
      ghost = null;
      this.ignoreClickUntil = Date.now() + 300;
      if (ev) this.gestures.onPull(from, [ev.lngLat.lng, ev.lngLat.lat], this.reach());
    };
    const up = (ev: any) => stop(ev);
    // Let go over the panel or outside the page: the map hears nothing of it.
    const leave = () => stop();
    this.map.on('mousemove', move);
    this.map.on('mouseup', up);
    window.addEventListener('mouseup', leave);
    this.cleanups.push(leave);
  };

  close(): void {
    this.closed = true;
    for (const cleanup of this.cleanups) cleanup();
    for (const { marker } of this.markers.values()) marker.remove();
    this.markers.clear();
    // The style may be gone already (basemap switch): nothing left to remove then.
    try {
      for (const id of [...LAYERS].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
      for (const id of [SOURCE, OPTIONS_SOURCE]) if (this.map.getSource(id)) this.map.removeSource(id);
    } catch { /* map removed */ }
  }
}
