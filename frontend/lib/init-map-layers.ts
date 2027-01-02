/**
 * init-map-layers.ts — view-only map layer + event setup for /map.
 *
 * The in-app WASM router + drag-edit route editor were decommissioned
 * (chore/decommission-wasm-routing). This module now builds ONLY the
 * read-only display layers (heatmap, DFCI, user activities/cells,
 * selected-activity highlight, variant overlays) and wires the view-only
 * interactions (trace hover popup, activity selection, heatmap inspect).
 *
 * Two exported functions:
 *   1. addMapSourcesAndLayers — pure layer/source setup
 *   2. wireMapEventHandlers   — view-only event wiring (refs + setters)
 */

import { WAYMARKED_LAYERS } from '@/lib/basemap-styles';
import { registerDirectionArrow, directionArrowLayout } from '@/lib/map-arrows';
import {
  communityTrailsSourceSpec, communityTrailsLineLayerSpec,
  communityTrailsArrowLayerSpec, LINE_CRISP_MINZOOM,
} from '@/lib/community-heatmap-layers';
import { ROUTE_COLOR, ROUTE_EDGE_COLOR } from '@/lib/constants';
import { NORMAL, OUTER_CASING_COLOR } from '@/lib/routing-style';
import type { ActivityItem } from '@/lib/map-utils';
import { trace } from '@/lib/perf-trace';
import {
  DFCI_COLOR, DFCI_COLOR_WHITE, DFCI_LINE_WIDTH, DFCI_DASH_ARRAY, DFCI_MIN_ZOOM,
} from '@/lib/routing-style';
import { communityPmtilesUrl, resolveCommunityPmtilesUrl } from '@/lib/cdn-cache';
import { getHeatmapAppearance } from '@/lib/heatmap-appearance';
import { userTraceLayerSpecs } from '@/lib/user-traces-layers';

// ── Event wiring interfaces (view-only) ──────────────────────────────
export interface MapEventRefs {
  popupHideTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  exploreModeRef: React.MutableRefObject<boolean>;
  activitiesRef: React.MutableRefObject<ActivityItem[]>;
  /** A route is being drawn: clicks and hovers belong to the drawing. */
  drawingRef?: React.MutableRefObject<boolean>;
}

export interface MapEventSetters {
  setTracePopup: (v: any) => void;
  setSelectedActivity: (v: any) => void;
  setHeatmapPopup: (v: any) => void;
  setHeatHover: (v: any) => void;
}

// =====================================================================
// 1. addMapSourcesAndLayers — pure layer setup (view-only)
// =====================================================================

/**
 * Run ONE independent block of map setup, isolating its failures.
 *
 * ⚠️ Why this exists (prod, 2026-10-12): `addMapSourcesAndLayers` was one long
 * straight-line function, so the FIRST statement that threw killed every block
 * after it. `registerDirectionArrow()` sits on line one and does two things that
 * CAN throw — `map.addImage()` raises `RangeError: mismatched image size` when
 * the declared size disagrees with the bitmap (what actually happened, at a
 * fractional devicePixelRatio), and `ctx.getImageData()` raises SecurityError on
 * browsers that block canvas reads. A failure there left `/map` with a bare
 * basemap and ZERO custom layers:
 * no heatmap, no DFCI, no user traces — and `layersReady` never set, which made
 * the "Calques" checkbox and the `H` shortcut inert. Nothing in the UI said why.
 *
 * The blocks are independent by construction (no block reads another's state),
 * so a failure is contained: loud in the console, non-fatal for the map. The
 * community heatmap — the core of the product — can no longer be taken down by
 * a decorative sprite or an optional overlay.
 */
function safeBlock(name: string, fn: () => void): void {
  try {
    fn();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[init-map-layers] block "${name}" failed — map continues without it:`, e);
  }
}

function addTerrainHillshade(m: any): void {
  // ① Terrain DEM — hillshade source (Terrarium encoding, free AWS tiles)
  m.addSource('terrain-dem', {
    type: 'raster-dem',
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    tileSize: 256,
    encoding: 'terrarium',
    maxzoom: 14,
  });
  m.addLayer({
    id: 'hillshade-layer',
    type: 'hillshade',
    source: 'terrain-dem',
    layout: { visibility: 'none' },
    paint: {
      'hillshade-shadow-color': '#3d2b1f',
      'hillshade-highlight-color': '#ffffff',
      'hillshade-exaggeration': 0.45,
      'hillshade-accent-color': '#3d2b1f',
    },
  });
}

function addWaymarkedOverlays(m: any): void {
  // ①b Waymarked Trails overlays (hiking GR/PR, cycling EuroVelo, MTB)
  for (const wl of WAYMARKED_LAYERS) {
    m.addSource(`waymarked-${wl.key}`, {
      type: 'raster',
      tiles: [`https://tile.waymarkedtrails.org/${wl.tileType}/{z}/{x}/{y}.png`],
      tileSize: 256,
      attribution: '© Waymarked Trails',
      minzoom: 0,
      maxzoom: 18,
    });
    m.addLayer({
      id: `waymarked-${wl.key}-layer`,
      type: 'raster',
      source: `waymarked-${wl.key}`,
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.85 },
    });
  }
}

function addCommunityHeatmap(m: any): void {
  // ② Community trail heatmap (ODbL, K-anonymity enforced) — PMTiles source.
  // The PMTiles binary lives on the public GCS bucket in prod (baked into
  // NEXT_PUBLIC_HEATMAP_URL); only in dev is it served same-origin. Resolve it
  // via communityPmtilesUrl() — a hardcoded `${origin}/heatmap-display.pmtiles`
  // returns the SPA index.html (200) in prod, so the source loaded HTML and the
  // heatmap silently rendered nothing. The pmtiles:// protocol is registered in
  // components/Map.tsx before the map is constructed. Source/layer specs are
  // shared with the home hero (lib/community-heatmap-layers.ts).
  trace('heatmap', 'source-add (PMTiles)');
  // Resolve the STABLE pmtiles URL synchronously so map init never blocks on the
  // network (communityPmtilesUrl does no fetch). null ⇒ prod misconfigured
  // (NEXT_PUBLIC_HEATMAP_URL unset) — skip the source rather than point it at the
  // SPA origin (index.html/200 = a silently blank heatmap); env-url.ts already
  // logged a loud error. The community layers are only added when the source is.
  const stablePmtiles = communityPmtilesUrl(window.location.origin);
  if (stablePmtiles) {
    m.addSource('community-trails', communityTrailsSourceSpec(stablePmtiles));

    // ②a-err + ②-fresh FIRST, before the layer adds: diagnostics and freshness
    // belong to the SOURCE, so a layer spec that throws must not cost us the
    // tile-error log nor pin the map on the 24 h-cached stable PMTiles.
    //
    // ②a-err: log vector tile load errors for debugging (per-tile, not fatal).
    m.on('error', (e: any) => {
      if (e.sourceId === 'community-trails') {
        console.warn('[heatmap] tile load error:', e.error?.message);
      }
    });

    // ②-fresh: NON-BLOCKING freshness upgrade. The source above uses the 24 h-
    // cached STABLE name so a returning visitor can render a day-old heatmap.
    // Resolve the freshness pointer off the critical path and, if it yields a
    // newer immutable snapshot, swap the source URL. Fire-and-forget: init has
    // already completed with a working source, so a slow/failed pointer just
    // leaves the stable name in place (never worse than today).
    resolveCommunityPmtilesUrl(window.location.origin)
      .then((fresh) => {
        if (!fresh || fresh === stablePmtiles) return;
        const src = m.getSource('community-trails');
        if (src && typeof src.setUrl === 'function') {
          trace('heatmap', 'source-upgrade (pointer)');
          src.setUrl(fresh);
        }
      })
      .catch(() => { /* keep the stable source */ });

    // ②-lines: THIN crisp lines over `trails`, from the source minzoom — the
    // ONLY community visual (the Strava look: one hue, light = rare, dark =
    // frequent). There is deliberately NO blurred layer under them any more:
    // the wide GLOW line layer went first (the "pâté" driver), then the
    // kernel-density `heatmap` over `heat_points` (2026-11-15), whose 10–16 px
    // halos merged into a solid mat up to z13. Starts hidden; useMapLayerSync
    // toggles it.
    m.addLayer(communityTrailsLineLayerSpec({ minzoom: LINE_CRISP_MINZOOM }));
    // ②-arrows: Direction arrows on predominantly one-way MTB/gravel singletrack.
    // Starts hidden; useMapLayerSync toggles it with the heatmap. maplibre
    // auto-rotates the line-placed chevrons to the feature's travel direction.
    m.addLayer(communityTrailsArrowLayerSpec());
    // ②a Hit layer for heatmap click interaction (explore mode)
    m.addLayer({
      id: 'community-trails-hit',
      type: 'line',
      source: 'community-trails',
      'source-layer': 'trails',
      minzoom: 11,
      layout: { visibility: 'none', 'line-cap': 'round' },
      paint: { 'line-width': 16, 'line-opacity': 0 },
    });

  }
}

function addDfciTrails(m: any): void {
  // ②b DFCI fire-prevention tracks (south France) — red & white
  m.addSource('dfci-trails', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  // White casing (wider, underneath)
  m.addLayer({
    id: 'dfci-trails-casing',
    type: 'line',
    source: 'dfci-trails',
    minzoom: DFCI_MIN_ZOOM,
    layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': DFCI_COLOR_WHITE,
      'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 10, 4, 14, 6, 16, 8],
      'line-opacity': 0.9,
    },
  });
  // Red dashed line on top
  m.addLayer({
    id: 'dfci-trails-line',
    type: 'line',
    source: 'dfci-trails',
    minzoom: DFCI_MIN_ZOOM,
    layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': DFCI_COLOR,
      'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1, 10, 2, 14, DFCI_LINE_WIDTH, 16, 5],
      'line-opacity': 0.9,
      'line-dasharray': DFCI_DASH_ARRAY,
    },
  });
  // DFCI labels — visible with the lines, "DFCI" far, "DFCI {ref}" close
  m.addLayer({
    id: 'dfci-trails-label',
    type: 'symbol',
    source: 'dfci-trails',
    minzoom: DFCI_MIN_ZOOM,
    layout: {
      visibility: 'none',
      'symbol-placement': 'line',
      'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 6, 400, 10, 200, 14, 120],
      'text-field': [
        'step', ['zoom'],
        'DFCI',                                       // z6-13: just "DFCI"
        14, ['concat', 'DFCI ', ['get', 'ref']],     // z14+: "DFCI D34-A1"
      ],
      'text-size': ['interpolate', ['linear'], ['zoom'], 6, 8, 10, 9, 14, 11],
      'text-font': ['Noto Sans Bold'],
      'text-rotation-alignment': 'viewport',
      'text-allow-overlap': false,
      'text-padding': 4,
    },
    paint: {
      'text-color': DFCI_COLOR,
      'text-halo-color': DFCI_COLOR_WHITE,
      'text-halo-width': 2,
      'text-halo-blur': 0,
    },
  });
}

function addUserLayers(m: any): void {
  // ③ User activity traces ("Ma heatmap") — glow halo + main line, ONE cyan
  // (MY_TRACES_COLOR) instead of per-sport colours so they contrast with the
  // pink→burgundy community ramp. Added AFTER addCommunityHeatmap (see
  // addMapSourcesAndLayers) so the rider's own traces always draw ON TOP of
  // the community heatmap when both are superposed.
  m.addSource('user-activities', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  // Glow (below), main line, then a wide transparent hit area that makes traces
  // easy to click/hover — specs shared with the per-user PMTiles swap
  // (lib/my-heatmap-file.ts) so both source flavours draw identically.
  for (const spec of userTraceLayerSpecs(getHeatmapAppearance().myColor)) m.addLayer(spec);

  // ③c User cell coverage — visited zoom-14 grid cells
  m.addSource('user-cells', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  m.addLayer({
    id: 'user-cells-fill',
    type: 'fill',
    source: 'user-cells',
    layout: { visibility: 'none' },
    paint: { 'fill-color': '#2d6a4f', 'fill-opacity': 0.18 },
  });
  m.addLayer({
    id: 'user-cells-outline',
    type: 'line',
    source: 'user-cells',
    layout: { visibility: 'none' },
    paint: { 'line-color': '#2d6a4f', 'line-width': 1, 'line-opacity': 0.4 },
  });

  // ③b Selected activity highlight — bright glow + prominent line on top
  m.addSource('selected-activity', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  // Outer glow (wide, blurred)
  m.addLayer({
    id: 'selected-activity-glow',
    type: 'line',
    source: 'selected-activity',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ffffff',
      'line-width': 20,
      'line-opacity': 0.6,
      'line-blur': 12,
    },
  });
  // Inner bright line
  m.addLayer({
    id: 'selected-activity-line',
    type: 'line',
    source: 'selected-activity',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['coalesce', ['get', 'color'], '#fff'],
      'line-width': 5,
      'line-opacity': 1,
    },
  });
  m.addLayer({
    id: 'selected-activity-arrows',
    type: 'symbol',
    source: 'selected-activity',
    minzoom: 10,
    layout: directionArrowLayout(),
  });

  // ③c Route opened from its link (?route=<id>): the colours of a route being drawn,
  // over a soft dark halo, readable on any basemap. Same widths as the high-contrast
  // toggle in useMapLayerSync (routing-style.ts).
  m.addSource('viewed-route', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  m.addLayer({
    id: 'viewed-route-outer-casing', type: 'line', source: 'viewed-route', layout: round,
    paint: {
      'line-color': OUTER_CASING_COLOR, 'line-width': NORMAL.viewOuterCasingWidth,
      'line-opacity': NORMAL.outerCasingOpacity, 'line-blur': NORMAL.outerCasingBlur,
    },
  });
  m.addLayer({
    id: 'viewed-route-inner-casing', type: 'line', source: 'viewed-route', layout: round,
    paint: {
      'line-color': ROUTE_EDGE_COLOR, 'line-width': NORMAL.viewInnerCasingWidth,
      'line-opacity': NORMAL.innerCasingOpacity, 'line-blur': NORMAL.innerCasingBlur,
    },
  });
  m.addLayer({
    id: 'viewed-route-line', type: 'line', source: 'viewed-route', layout: round,
    paint: { 'line-color': ROUTE_COLOR, 'line-width': NORMAL.viewCoreWidth },
  });
  m.addLayer({
    id: 'viewed-route-arrows', type: 'symbol', source: 'viewed-route', minzoom: 10,
    layout: directionArrowLayout(),
  });

  // ③c-bis Variant overlays — read-only alternate trace overlays
  m.addSource('variant-overlays', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  m.addLayer({
    id: 'variant-overlays-line',
    type: 'line',
    source: 'variant-overlays',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['coalesce', ['get', 'color'], '#9c27b0'],
      'line-width': 3,
      'line-opacity': 0.7,
      'line-dasharray': [6, 3],
    },
  });
}

export function addMapSourcesAndLayers(m: any): void {
  // Each block is isolated (see safeBlock): one failing block must never blank
  // the whole map. Order is preserved because it IS the z-order — layers added
  // later draw on top (hillshade/waymarked under the heatmap, user traces over).
  safeBlock('direction-arrow sprite', () => registerDirectionArrow(m));
  safeBlock('terrain + hillshade', () => addTerrainHillshade(m));
  safeBlock('waymarked overlays', () => addWaymarkedOverlays(m));
  // ORDER MATTERS: MapLibre draws later layers on top. The user's traces
  // ("Ma heatmap") must come after the community heatmap so they stay readable
  // when both are toggled on — pinned by init-map-layers-my-heatmap.test.ts.
  safeBlock('community heatmap', () => addCommunityHeatmap(m));
  safeBlock('DFCI trails', () => addDfciTrails(m));
  safeBlock('user layers', () => addUserLayers(m));
}

// =====================================================================
// 2. wireMapEventHandlers — view-only event wiring
// =====================================================================

export function wireMapEventHandlers(
  m: any,
  refs: MapEventRefs,
  setters: MapEventSetters,
): void {
  /** Subscribes, except while a route is being drawn. */
  const on = (type: string, layer: string | null, handler: (e: any) => void) => {
    const guarded = (e: any) => { if (!refs.drawingRef?.current) handler(e); };
    if (layer) m.on(type, layer, guarded); else m.on(type, guarded);
  };
  // ── Trace hover popup ─────────────────────────────────────────────────
  const cancelPopupHide = () => {
    if (refs.popupHideTimerRef.current) {
      clearTimeout(refs.popupHideTimerRef.current);
      refs.popupHideTimerRef.current = null;
    }
  };
  const schedulePopupHide = () => {
    cancelPopupHide();
    refs.popupHideTimerRef.current = setTimeout(() => setters.setTracePopup(null), 300);
  };
  const showPopup = (e: any) => {
    const feat = e.features?.[0];
    if (!feat) return;
    const pt = m.project(e.lngLat);
    cancelPopupHide();
    // The list entry is the source of truth (and the only one on the per-user
    // PMTiles path, whose tiles carry just id + sport); feature properties
    // are the fallback.
    const p = feat.properties ?? {};
    const act = p.id ? refs.activitiesRef.current.find((a) => a.id === p.id) : undefined;
    setters.setTracePopup({
      x: pt.x, y: pt.y,
      name: act?.name || p.name || 'Activite',
      sport: act?.sport || p.sport || '',
      distance_m: act?.distance_m || p.distance_m || 0,
      elevation_gain_m: act?.elevation_gain_m || p.elevation_gain_m || 0,
      activity_date: act?.activity_date || p.activity_date || p.created_at || null,
      actId: p.id || '',
    });
  };
  const movePopup = (e: any) => {
    const pt = m.project(e.lngLat);
    setters.setTracePopup((prev: any) => prev ? { ...prev, x: pt.x, y: pt.y } : null);
  };
  // Use the wider hit layer for hover/click — easier to interact with
  on('mouseenter', 'user-activities-hit', (e: unknown) => {
    m.getCanvas().style.cursor = 'pointer';
    showPopup(e);
  });
  on('mousemove', 'user-activities-hit', movePopup);
  on('mouseleave', 'user-activities-hit', () => {
    m.getCanvas().style.cursor = '';
    schedulePopupHide();
  });
  on('click', 'user-activities-hit', (e: any) => {
    const feat = e.features?.[0];
    const actId = feat?.properties?.id;
    if (!actId) return;
    const act = refs.activitiesRef.current.find((a) => a.id === actId);
    if (act) {
      setters.setSelectedActivity(act);
      const [minLon, minLat, maxLon, maxLat] = act.bbox;
      if (minLon === maxLon && minLat === maxLat) {
        (m as any).flyTo({ center: act.center, zoom: 14, speed: 1.0 });
      } else {
        (m as any).fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 60, maxZoom: 16 });
      }
    }
  });

  // ── Heatmap explore mode: click, hover, cursor ────────────────────
  on('click', 'community-trails-hit', (e: any) => {
    // Outside explore mode a click on one of the rider's OWN traces selects
    // that trace; anywhere else the counts open too. A phone has no hover, so
    // without this the tooltip's numbers were unreachable there.
    if (!refs.exploreModeRef.current) {
      const own = m.queryRenderedFeatures(e.point, { layers: ['user-activities-hit'] });
      if (own.length > 0) return;
    }
    const feat = e.features?.[0];
    if (!feat) return;
    const pt = m.project(e.lngLat);
    setters.setHeatmapPopup({
      x: pt.x, y: pt.y,
      lngLat: [e.lngLat.lng, e.lngLat.lat],
      sport: String(feat.properties?.sport || ''),
      userCount: Number(feat.properties?.user_count || 0),
      passCount: Number(feat.properties?.pass_count || 0),
      forwardCount: Number(feat.properties?.forward_count || 0),
      backwardCount: Number(feat.properties?.backward_count || 0),
      edgeCoords: feat.geometry?.coordinates || [],
    });
  });
  on('mouseenter', 'community-trails-hit', () => {
    m.getCanvas().style.cursor = 'pointer';
  });
  on('mouseleave', 'community-trails-hit', () => {
    m.getCanvas().style.cursor = '';
    setters.setHeatHover(null);
  });
  // Hover tooltip for heatmap segments (non-explore mode) — throttled to 60fps
  let heatHoverRaf = 0;
  on('mousemove', 'community-trails-hit', (e: any) => {
    if (refs.exploreModeRef.current) { setters.setHeatHover(null); return; }
    cancelAnimationFrame(heatHoverRaf);
    heatHoverRaf = requestAnimationFrame(() => {
      const pt = m.project(e.lngLat);
      const feats = m.queryRenderedFeatures(pt, { layers: ['community-trails-hit'] });
      if (!feats.length) return;
      const bySport: Record<string, { userCount: number; passCount: number }> = {};
      for (const f of feats) {
        const sport = String(f.properties?.sport || '');
        const uc = Number(f.properties?.user_count || 0);
        const pc = Number(f.properties?.pass_count || 0);
        const prev = bySport[sport];
        if (prev) {
          // Keep passes AND contributors from the SAME feature (the busiest
          // one under the cursor): two separate maxima could pair one trace's
          // passes with another trace's contributor count (2026-11-16).
          if (pc > prev.passCount || (pc === prev.passCount && uc > prev.userCount)) {
            prev.userCount = uc;
            prev.passCount = pc;
          }
        } else {
          bySport[sport] = { userCount: uc, passCount: pc };
        }
      }
      const sports: Array<{ sport: string; userCount: number; passCount: number }> = [];
      for (const [sport, v] of Object.entries(bySport)) sports.push({ sport, ...v });
      sports.sort((a, b) => b.passCount - a.passCount);
      setters.setHeatHover({
        x: pt.x, y: pt.y, sports,
        totalUsers: sports.length ? Math.max(...sports.map(s => s.userCount)) : 0,
      });
    });
  });

  // The counts popup is pinned to the screen point that was clicked: once the
  // map moves under it, it would point at another place. Close it instead.
  for (const ev of ['dragstart', 'zoomstart']) {
    m.on(ev, () => setters.setHeatmapPopup(null));
  }

  // Deselect activity when clicking on empty map area
  on('click', null, (e) => {
    const heatHits = m.queryRenderedFeatures(e.point, { layers: ['community-trails-hit'] });
    // In explore mode, don't deselect if clicking on a heatmap edge
    if (refs.exploreModeRef.current && heatHits.length > 0) return;
    const hits = m.queryRenderedFeatures(e.point, { layers: ['user-activities-hit'] });
    // The counts popup closes on a click that opens nothing: off the heatmap,
    // or (outside explore mode) on one of the rider's own traces.
    if (heatHits.length === 0 || hits.length > 0) setters.setHeatmapPopup(null);
    if (hits.length === 0) setters.setSelectedActivity(null);
  });

}
