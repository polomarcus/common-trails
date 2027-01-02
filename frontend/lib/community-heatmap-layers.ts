/**
 * community-heatmap-layers.ts — shared source/layer specs for the community
 * heatmap rendered from the STATIC `heatmap-display.pmtiles` binary.
 *
 * Display doctrine (CLAUDE.md): the static PMTiles is the PRIMARY display
 * artefact; the live `/heatmap/tiles/...` MVT endpoint is a DB-backed
 * FALLBACK only. Every page that draws the community heatmap must go through
 * these specs (fed by `getPmtilesUrl()`), never through the live endpoint.
 *
 * Consumers:
 *   - /map  → lib/init-map-layers.ts (layers start hidden, toggled by hooks)
 *   - /     → app/page.tsx hero background (layers visible immediately,
 *             slightly translucent, filtered per sport by the hero chips)
 *
 * The paint/layout expressions are the single source of truth. NOTE:
 * useMapLayerSync / useHeatmapControl re-set the opacity ramps on /map — they
 * IMPORT the constants below, so a retune here reaches /map too.
 *
 * Look (2026-11-15, "traits fins"): the community heatmap is THIN CRISP LINES
 * ONLY, one hue, light = rare → dark = frequent (the Strava heatmap read). The
 * blurred kernel-density `heatmap` layer that used to sit under the lines is
 * GONE from the map: up to z13 it drew a 10–16 px pink halo around every trace,
 * at z9 the halos merged into a solid mat, and the map only became readable
 * once it faded out (z14–16). The tileset still ships its `heat_points`
 * source-layer (backend unchanged); nothing draws it any more.
 */

import { directionArrowLayout } from '@/lib/map-arrows';

export const COMMUNITY_TRAILS_SOURCE = 'community-trails';
export const COMMUNITY_TRAILS_GLOW_LAYER = 'community-trails-glow';
export const COMMUNITY_TRAILS_LINE_LAYER = 'community-trails-line';
export const COMMUNITY_TRAILS_ARROW_LAYER = 'community-trails-arrows';

/** Zoom floor for the thin crisp line layer — pinned to the SOURCE's own
 *  `minzoom` (communityTrailsSourceSpec), i.e. the lines draw wherever the
 *  tileset actually has data. Since the density layer was removed (2026-11-15)
 *  the lines are the ONLY community visual, so this floor is also the zoom at
 *  which the heatmap appears at all.
 *
 *  Was 9, on the assumption that below that the lines "would just be noise".
 *  Measured on the real prod tileset instead (2026-10-12) — at z8.4 over
 *  Montpellier the viewport holds 41 285 `trails` features and 6 818
 *  `heat_points`, yet ZERO lines were drawn: the floor hid them, and the raster
 *  radius there is only ~3 px (2 px @z6 → 4 px @z10), so a dense region rendered
 *  as a handful of faint bubbles. Dropping the floor to the source minzoom draws
 *  5 401 lines in that same view — a continuous Montpellier↔Nîmes network — and
 *  z6.2 (national) still reads as corridors, not noise. The assumption was
 *  simply wrong; keep this EQUAL to the source minzoom (a test pins it). */
export const LINE_CRISP_MINZOOM = 6;

/** oneway_score >= this ⇒ a trail is ridden predominantly ONE way (backend
 *  circular-concentration R; mirror of raw_trace_display.ONEWAY_SCORE_THRESHOLD).
 *  NOTE: this is NO LONGER the arrow gate — the arrow gate is the directional
 *  DOMINANCE RATIO below (a weakly-directional R≈0.6 trail is noise, not signal).
 *  oneway_score is retained only to drive the intensity ramps. */
export const ONEWAY_SCORE_THRESHOLD = 0.6;

/** ⭐ Directional-dominance gate for the arrows (Paul, 2026-08: "arrows should be
 *  useful mainly when ~95% of rides go the SAME direction").
 *
 *  dominance = |forward_count − backward_count| / (forward_count + backward_count)
 *
 *  Ratio → one-way-percentage mapping: for a majority fraction p of passes in the
 *  dominant direction, dominance = |p − (1−p)| = 2p − 1, i.e.  p = (1 + dominance) / 2.
 *    dominance 0.6 → 80% one-way
 *    dominance 0.8 → 90% one-way   ← the gate (clearly one-way)
 *    dominance 0.9 → 95% one-way   (Paul's stated "~95%" ideal)
 *    dominance 1.0 → 100% one-way
 *
 *  Gated at 0.8 (≥90% one-way) so a rendered arrow MEANS "this trail is clearly
 *  one-way"; a 60/40 (dominance 0.2) or 50/50 (0.0) trail draws NO arrow. */
export const DOMINANCE_THRESHOLD = 0.8;

/** Minimum directional passes (forward_count + backward_count) before a trail is
 *  arrowed. A lone GPS traversal is trivially one-way, so require multi-pass
 *  confirmation. Doubles as the divide-by-zero guard for the dominance ratio
 *  (fwd+bwd >= 3 > 0). */
export const ARROW_MIN_PASS_COUNT = 3;

/** Intensity ramps key on oneway_score, but only strongly-dominant trails now
 *  survive the dominance gate, so re-center the ramp domain to start at this
 *  higher floor (was ONEWAY_SCORE_THRESHOLD=0.6) — otherwise every shown arrow
 *  sat in the ramp's upper region with no visible contrast. A shown trail below
 *  this floor simply clamps to the minimum (faintest/smallest) intensity. */
export const ARROW_RAMP_FLOOR = 0.8;

/** Arrows only ever render for the off-road singletrack family (mtb/gravel) —
 *  the sports whose descents have a meaningful dominant direction. Road/running
 *  are commuter/loop networks: never arrowed. Mirrors the backend
 *  raw_trace_display._DIRECTIONAL_SPORTS. */
const ARROW_SPORTS = ['mtb', 'gravel'];

/** Zoom floor for arrows: below z13 tippecanoe's low-zoom coalescing merges
 *  features across cells and mixes oneway_scores, so only arrow at street zoom. */
export const ARROW_MINZOOM = 13;

/** Vector source spec for the PMTiles heatmap display file.
 *  `url` must be a `pmtiles://…` URL (see lib/cdn-cache.ts::getPmtilesUrl and
 *  lib/pmtiles-protocol.ts — the protocol is registered in components/Map.tsx). */
export function communityTrailsSourceSpec(url: string) {
  return {
    type: 'vector',
    url,
    minzoom: 6,
    maxzoom: 14,
  };
}

export interface CommunityLayerOptions {
  /** Initial visibility. /map starts hidden (hooks toggle it); the hero starts visible. */
  visible?: boolean;
  /** Layer minzoom (default 10, matching /map). The hero lowers it so the
   *  background never looks empty when panned/zoomed out slightly. */
  minzoom?: number;
  /** Multiplies the data-driven opacity ramps (hero background dims slightly).
   *  Default 1 → emits the plain ramps, byte-identical to the historical /map specs. */
  opacityMult?: number;
  /** Multiplies the LINE width ramp (line layer only). Default 1. The hero
   *  thins the lines: it is a BACKGROUND behind the title and CTAs. */
  widthMult?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Expr = any;

// Exported SSOT: the /map hooks (useMapLayerSync, useHeatmapControl) that re-set
// paint at runtime MUST route through this instead of hand-writing
// `['*', mult, ramp]`, or they reintroduce the invalid-zoom-wrapper bug for any
// zoom-driven ramp (LINE_WIDTH_RAMP × the hero's widthMult, today).
export function withMult(ramp: Expr, mult: number): Expr {
  if (mult === 1) return ramp;
  // maplibre forbids a `zoom` expression ANYWHERE except as the direct input to
  // a top-level step/interpolate. So `['*', mult, <zoom-interpolate>]` is an
  // INVALID paint value — the layer fails style validation and is SILENTLY
  // dropped (no throw; an `error` event fires). That is how the hero's former
  // density layer once stopped rendering (its zoom-driven opacity × 0.9).
  // For a zoom-driven ramp, fold the multiplier into the interpolate OUTPUT stops
  // instead (numerically identical, and legal). Data-driven ramps (`['get', …]`,
  // e.g. line/glow opacity) keep the simple `['*', …]` wrapper — legal there.
  if (
    Array.isArray(ramp) && ramp[0] === 'interpolate' &&
    Array.isArray(ramp[2]) && ramp[2][0] === 'zoom'
  ) {
    const folded: Expr = ramp.slice(0, 3); // 'interpolate', interpolation, ['zoom']
    for (let i = 3; i < ramp.length; i += 2) {
      folded.push(ramp[i]); // stop input (zoom level) — unchanged
      const out = ramp[i + 1];
      folded.push(typeof out === 'number' ? mult * out : ['*', mult, out]);
    }
    return folded;
  }
  return ['*', mult, ramp];
}

// Glow opacity — kept LOW so many overlapping glows in a dense city centre
// accumulate GRADUALLY (Strava-style density gradient) instead of instantly
// saturating into a solid orange blob. Retuned down (was up to 0.4) as part of
// fix/heatmap-oversaturation: at ~0.16 top, three stacked glows still only reach
// ~1-(1-0.16)^3 ≈ 0.41 alpha, so popular corridors bloom without filling in.
export const GLOW_OPACITY_RAMP: Expr = ['interpolate', ['linear'], ['get', 'heat_score'],
  0, 0.04, 0.5, 0.07, 1.0, 0.1,
];

// heat_score → value, with stops spread over the range the data ACTUALLY spans.
// Measured on prod (Montpellier, 2026-11-15): heat_score sits almost entirely in
// 0.2–0.85 — none below 0.1, none above 0.9. The old ramps spent their stops on
// 0 and 1.0, so nearly every trace got the same mid value; here every stop lands
// where there is data, and the tails just clamp.
const byScore = (a: number, b: number, c: number, d: number): Expr =>
  ['interpolate', ['linear'], ['get', 'heat_score'], 0.2, a, 0.45, b, 0.65, c, 0.85, d];

// Line opacity — data-driven ONLY, no zoom ramp. The old zoom dependence (more
// opaque at z8 and z17, capped at 0.6 in between) existed to fight the blurred
// density layer drawn underneath: hairlines lost at regional zoom, an orange
// "pâté" where both stacked. That layer is gone, so the line carries the read
// alone at every zoom and opacity simply grows with popularity: a rare trace is
// half-transparent, a frequent one fully opaque. Validated live on prod at
// z7.9 / 9.2 / 11.6 / 13. `withMult` wraps it as ['*', mult, ramp] — legal for a
// data-driven ramp — for the hero and the "Apparence" opacity setting.
export const LINE_OPACITY_RAMP: Expr = byScore(0.5, 0.75, 0.9, 1);

// ⭐ SSOT colour ramp: ONE hue (magenta → burgundy, ~330–336°), LIGHT = rare →
// DARK = frequent — the Strava heatmap read. The old plum → pink → orange ramp
// did not encode frequency: its stops sat on 0…1 while the data lives in
// 0.2–0.85, so nearly everything rendered the same mid pink (and the darkest
// colour went to the RAREST traces). Luminance strictly decreases along the
// stops (pinned by a test). The legends and the home illustration read it too.
export const HEAT_RAMP_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0.2, '#f5b3cf'], [0.4, '#e0619e'], [0.6, '#c2185b'],
  [0.75, '#8e0f4a'], [0.9, '#5c0a33'],
];
// The ramp for legends/illustrations, stretched to 0…1 (left = rare, right =
// frequent). The paint stops span 0.2–0.9 and clamp outside, so drawing them at
// their raw positions would give every legend flat 20 % / 10 % tails.
const RAMP_LO = HEAT_RAMP_STOPS[0][0];
const RAMP_HI = HEAT_RAMP_STOPS[HEAT_RAMP_STOPS.length - 1][0];
export const HEAT_RAMP_LEGEND_STOPS: ReadonlyArray<readonly [number, string]> = HEAT_RAMP_STOPS
  .map(([pos, color]) => [(pos - RAMP_LO) / (RAMP_HI - RAMP_LO), color] as const);
// The same as a CSS gradient — for legends in plain HTML.
export const HEAT_RAMP_CSS = `linear-gradient(to right, ${HEAT_RAMP_LEGEND_STOPS
  .map(([pos, color]) => `${color} ${Math.round(pos * 1000) / 10}%`).join(', ')})`;

// ⭐ SSOT width ramp — the /map hooks (useMapLayerSync) IMPORT it instead of
// re-declaring it, so a paint retune here can't silently fail to reach /map
// (the 2026-08-05 bug: the spec was thinned but the hooks re-set the OLD ramp).
// THIN at regional zoom: ~55k features can be on screen at z8, and the old
// 0.8–2.6 px lines filled whole areas in. 0.4–1.2 px at z8 keeps a network of
// hairlines in which the frequent corridors still stand out; widths then grow
// with zoom up to street level. Validated live on prod at z7.9 / 9.2 / 11.6 / 13.
export const LINE_WIDTH_RAMP: Expr = ['interpolate', ['exponential', 1.5], ['zoom'],
  8, byScore(0.4, 0.55, 0.8, 1.2),
  10, byScore(0.5, 0.7, 1, 1.5),
  13, byScore(0.9, 1.3, 1.9, 2.8),
  16, byScore(1.6, 2.3, 3.4, 4.6),
  18, byScore(2.2, 3.2, 4.6, 6),
];
// BUNDLE MERGE at street zoom (Paul, 2026-11-16: « fusionner les traces très
// proches »). Each activity is its own feature, so a corridor ridden 500× is
// 500 near-parallel 1–3 px lines a few metres apart: at z15+ it reads as a
// hatched comb, not one path. A blur that grows with the number of OVERLAPPING
// traces (`pass_count`, the real distinct-activity count at that spot — NOT
// heat_score, which is a per-contributor-capped popularity and stays low on a
// one-rider bundle) melts a busy bundle into one soft band, while a lone trace
// (pass ≤ 3) keeps a crisp edge. Nothing below z13: at regional zoom the lines
// are hairlines and a blur would only wash them out. Zoom stays the top-level
// input (maplibre requirement); line-blur is data-driven so the inner ramp may
// read a feature property. Merge validated live on prod (Le Lez, z15.5/z17.2).
// CAP: the blur never exceeds the THINNEST line width at that zoom (~1.27 px
// at z15, ~1.84 px at z17, 2.2 px at z18 — LINE_WIDTH_RAMP's lowest stop). A
// blur wider than its line drops the line's peak alpha, so a busy-but-unpopular
// bundle (high pass_count, low capped heat_score → thinnest width) would fade
// into a smear instead of merging. The hero scales it with its widthMult.
const byPasses = (a: number, b: number, c: number): Expr =>
  ['interpolate', ['linear'], ['get', 'pass_count'], 3, a, 15, b, 60, c];
export const LINE_BLUR_RAMP: Expr = ['interpolate', ['linear'], ['zoom'],
  13, 0,
  15, byPasses(0, 0.8, 1.2),
  17, byPasses(0.2, 1.4, 1.8),
  18, byPasses(0.3, 1.8, 2.2),
];
export const GLOW_WIDTH_RAMP: Expr = ['interpolate', ['exponential', 1.5], ['zoom'],
  10, ['interpolate', ['linear'], ['get', 'heat_score'], 0, 1, 0.3, 1.6, 0.7, 2.6, 1, 3.6],
  13, ['interpolate', ['linear'], ['get', 'heat_score'], 0, 1.4, 0.3, 2.2, 0.7, 3.4, 1, 4.6],
  16, ['interpolate', ['linear'], ['get', 'heat_score'], 0, 1.8, 0.3, 2.8, 0.7, 4, 1, 5.5],
];

/** Home hero: the heatmap is a BACKGROUND behind the title and CTAs, so its
 *  lines are drawn lighter than on /map (thinner, more transparent). With the
 *  ramps above, at the hero's zoom (~z9–10) that is opacity ≈ 0.28–0.55 and
 *  width ≈ 0.3–0.9 px — and no blurred halo any more (the density layer the
 *  hero used to draw under its lines is gone). */
export const HERO_HEATMAP = { lineOpacity: 0.55, lineWidth: 0.6 } as const;

/** Soft bloom around popular trails — Garmin-style diffused edges. */
export function communityTrailsGlowLayerSpec(opts: CommunityLayerOptions = {}) {
  const { visible = false, minzoom = 10, opacityMult = 1 } = opts;
  return {
    id: COMMUNITY_TRAILS_GLOW_LAYER,
    type: 'line',
    source: COMMUNITY_TRAILS_SOURCE,
    'source-layer': 'trails',
    minzoom,
    layout: {
      visibility: visible ? 'visible' : 'none',
      'line-cap': 'round',
      'line-join': 'round',
      'line-sort-key': ['get', 'user_count'],
    },
    paint: {
      // Glow ramp: warm pink → orange so popular roads bloom warmer.
      'line-color': ['interpolate', ['linear'], ['get', 'heat_score'],
        0, '#a83275', 0.4, '#d63384', 0.7, '#f06595', 1.0, '#ff8c42',
      ],
      // Glow WIDTH — capped hard (was up to 16-22 px). In prod most urban ways
      // sit at heat_score ~0.25-0.5 (heat_score = log2(1+user_count)/8 + highway
      // boost, and the beta is mostly user_count=1), so the 0.3 stop is the one
      // that fills the dense centre — it drops the most (z13 8→3.5). A gentle
      // curve keeps low/mid density thin (reads as corridor structure) and lets
      // only genuinely popular roads bloom to the ~6-10 px cap.
      // Slimmed glow to match the thinner core (pâté fix, 2026-08-05). SSOT const.
      'line-width': GLOW_WIDTH_RAMP,
      // Tighter blur so a glow stays close to its own line and doesn't wash into
      // neighbouring streets (a wide+blurred glow was the other blob driver).
      'line-blur': ['interpolate', ['linear'], ['get', 'heat_score'],
        0, 1, 0.3, 1.5, 0.7, 2.5, 1.0, 3,
      ],
      'line-opacity': withMult(GLOW_OPACITY_RAMP, opacityMult),
      // Smooth fade when H key toggles heatmap
      'line-opacity-transition': { duration: 300, delay: 0 },
    },
  };
}

/** Crisp trail lines — THE community heatmap visual (the only one since the
 *  blurred density layer was removed). Popularity (`heat_score`) drives colour
 *  (light → dark), width and opacity together. */
export function communityTrailsLineLayerSpec(opts: CommunityLayerOptions = {}) {
  const { visible = false, minzoom = 10, opacityMult = 1, widthMult = 1 } = opts;
  return {
    id: COMMUNITY_TRAILS_LINE_LAYER,
    type: 'line',
    source: COMMUNITY_TRAILS_SOURCE,
    'source-layer': 'trails',
    minzoom,
    layout: {
      visibility: visible ? 'visible' : 'none',
      'line-cap': 'round',
      'line-join': 'round',
      'line-sort-key': ['get', 'user_count'],
    },
    paint: {
      // Single-hue ramp from HEAT_RAMP_STOPS (the SSOT the legends also read):
      // light pink (rare) → dark burgundy (frequent).
      'line-color': ['interpolate', ['linear'], ['get', 'heat_score'],
        ...HEAT_RAMP_STOPS.flatMap(([pos, color]) => [pos, color]),
      ],
      // Hairlines at regional zoom, growing with zoom and popularity. SSOT const.
      'line-width': withMult(LINE_WIDTH_RAMP, widthMult),
      // Busy bundles of near-parallel traces melt into one band at street
      // zoom; lone traces stay crisp. SSOT const (see LINE_BLUR_RAMP).
      'line-blur': withMult(LINE_BLUR_RAMP, widthMult),
      'line-opacity': withMult(LINE_OPACITY_RAMP, opacityMult),
      'line-opacity-transition': { duration: 300, delay: 0 },
    },
  };
}

/**
 * MapLibre filter for a sport chip on the PMTiles `trails` layer (features
 * carry a `sport` property, one feature per `(osm_way_id, sport)`).
 *
 * - `'all'` → `null` (setFilter(null) clears the filter).
 * - `'offroad'` → expands to mtb + offroad + gravel, mirroring the backend
 *   SSOT `app/config.py::expand_sport` (offroad has no dedicated heat edges
 *   for most data — see reference_offroad_no_heat_edges).
 * - `'gravel+offroad'` → those two (the route planner, where a ride that says
 *   neither gravel nor mtb goes with each of them).
 */
export function communityHeatSportFilter(sport: string): Expr | null {
  if (sport === 'all') return null;
  const sports = sport === 'offroad' ? ['mtb', 'offroad', 'gravel'] : sport.split('+');
  return ['in', ['get', 'sport'], ['literal', sports]];
}

/** Layer ids the sport chip filters: the crisp line + the invisible click-hit
 *  layer (both over `trails`, whose features carry `sport`). The arrows have a
 *  rule of their own to keep: see `applyCommunityHeatSportFilter`. */
export const COMMUNITY_TRAILS_SPORT_FILTERED_LAYERS = [
  COMMUNITY_TRAILS_LINE_LAYER,
  'community-trails-hit',
] as const;

/**
 * Apply a sport chip to the community heatmap on a live map — SSOT so the home
 * hero AND `/map` filter identically. `/map` never called this (its chips only
 * updated React state, never `setFilter`) so its sport filter did nothing until
 * 2026-08-15; home worked because `app/page.tsx` filtered inline. Extracting the
 * one helper both call closes that drift. Safe on partial maps (the community
 * layers are skipped when `NEXT_PUBLIC_HEATMAP_URL` is unset) — each layer is
 * `getLayer`-guarded.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyCommunityHeatSportFilter(map: any, sport: string): void {
  const filter = communityHeatSportFilter(sport);
  for (const id of COMMUNITY_TRAILS_SPORT_FILTERED_LAYERS) {
    if (map?.getLayer?.(id)) map.setFilter(id, filter);
  }
  // The arrows say which way a trail is ridden: they go with its line.
  if (map?.getLayer?.(COMMUNITY_TRAILS_ARROW_LAYER)) {
    map.setFilter(COMMUNITY_TRAILS_ARROW_LAYER, [...communityDirectionArrowFilter(), ...(filter ? [filter] : [])]);
  }
}

/**
 * Filter for the direction-arrow layer: STRONGLY one-way, multi-pass, mtb/gravel
 * trails only. The PRIMARY gate is the directional DOMINANCE RATIO — a weakly
 * one-way (~60%) trail is noise, so an arrow only renders when the dominant
 * direction is ≥90% of directional passes (DOMINANCE_THRESHOLD, see there for the
 * ratio→% mapping). All three clauses are load-bearing —
 *   - forward_count + backward_count >= min: enough directional data (a lone pass
 *     is trivially one-way and would spray arrows over every single trace) AND the
 *     divide-by-zero guard for the ratio;
 *   - dominance ratio >= threshold: |fwd − bwd| / (fwd + bwd) >= DOMINANCE_THRESHOLD,
 *     expressed in the algebraically-equivalent NO-DIVISION form
 *     |fwd − bwd| >= T·(fwd + bwd) so no float division runs inside the filter
 *     expression (also sidesteps a 0/0 for degenerate features);
 *   - sport ∈ mtb/gravel: only off-road singletrack has a meaningful direction.
 */
export function communityDirectionArrowFilter(): Expr {
  const fwd: Expr = ['get', 'forward_count'];
  const bwd: Expr = ['get', 'backward_count'];
  const total: Expr = ['+', fwd, bwd];
  const absDiff: Expr = ['abs', ['-', fwd, bwd]];
  return ['all',
    // enough directional passes (also guards divide-by-zero for the ratio)
    ['>=', total, ARROW_MIN_PASS_COUNT],
    // dominance: |fwd-bwd|/(fwd+bwd) >= T  ⇔  |fwd-bwd| >= T*(fwd+bwd) (no float div)
    ['>=', absDiff, ['*', DOMINANCE_THRESHOLD, total]],
    ['in', ['get', 'sport'], ['literal', ARROW_SPORTS]],
  ];
}

/** ⭐ DOMINANCE ramps — make the DOMINANT direction unmistakable, not just
 *  present. The backend orients every directional feature's geometry to the
 *  more-popular travel direction (raw_trace_display._orient_directional_run),
 *  so `symbol-placement:'line'` already auto-rotates all of a trail's chevrons
 *  the SAME dominant way (no more overlapping opposite arrows = the "both ways"
 *  star). On top of that we scale the arrow by `oneway_score` (the circular
 *  concentration R∈[0,1]): a just-past-the-floor trail draws faint + small, a
 *  strongly one-way descent (R→1) draws bold + large — so STRENGTH of dominance
 *  reads at a glance. Both key off a plain `['get','oneway_score']` (data-driven,
 *  legal as icon-opacity paint / icon-size layout). Since only strongly-dominant
 *  trails now survive the ratio gate, the ramp domain is re-centered to start at
 *  ARROW_RAMP_FLOOR (was ONEWAY_SCORE_THRESHOLD) so there's still visible
 *  contrast among the shown arrows; anything below the floor clamps to the min. */
export const ARROW_OPACITY_RAMP: Expr = ['interpolate', ['linear'], ['get', 'oneway_score'],
  ARROW_RAMP_FLOOR, 0.55, 0.9, 0.8, 1.0, 1.0,
];
export const ARROW_SIZE_RAMP: Expr = ['interpolate', ['linear'], ['get', 'oneway_score'],
  ARROW_RAMP_FLOOR, 0.8, 1.0, 1.2,
];

/**
 * Direction arrows on predominantly one-way MTB/gravel trails, pointing the
 * DOMINANT (more-ridden) way.
 *
 * ⭐ `symbol-placement:'line'` makes maplibre AUTO-rotate each chevron to
 * follow the feature's coordinate order, so we emit NO `mean_bearing` and set
 * NO `icon-rotate` (either would double-rotate). The KEY is that the backend
 * orients each directional feature's coordinate order to the more-popular
 * travel direction (`_orient_directional_run`), so every arrow on a trail
 * points the same dominant way — you can read which direction wins. The chevron
 * image (`direction-arrow`) is registered once by `registerDirectionArrow`
 * (map-arrows.ts) — the SAME sprite the activity arrows use. Gated by
 * `communityDirectionArrowFilter` + `ARROW_MINZOOM`; `oneway_score` drives the
 * opacity/size so dominance STRENGTH is visible (see the ramps above).
 */
export function communityTrailsArrowLayerSpec(opts: CommunityLayerOptions = {}) {
  const { visible = false } = opts;
  return {
    id: COMMUNITY_TRAILS_ARROW_LAYER,
    type: 'symbol',
    source: COMMUNITY_TRAILS_SOURCE,
    'source-layer': 'trails',
    minzoom: ARROW_MINZOOM,
    filter: communityDirectionArrowFilter(),
    layout: {
      ...directionArrowLayout({ 'icon-size': ARROW_SIZE_RAMP }),
      visibility: visible ? 'visible' : 'none',
    },
    paint: {
      // Fainter for a barely-one-way trail, bold for a strongly one-way one.
      'icon-opacity': ARROW_OPACITY_RAMP,
    },
  };
}
