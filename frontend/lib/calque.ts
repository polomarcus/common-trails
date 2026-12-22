// The raster "calques" (XYZ overlays for gpx.studio / VisuGPX) the build
// publishes — mirrors the backend SSOT in build_pmtiles.py (_CALQUE_SPORTS,
// calque_prefix, DEFAULT_CALQUE_SPORT, DEFAULT_CALQUE_MAX_ZOOM).

export const CALQUE_BASE = 'https://chemins-communs.fr/tiles';

// `bike` = every cycling sport (road + gravel + MTB + off-road) in one overlay:
// the one a route planner wants by default. The others are one sport each.
export const CALQUE_KEYS = ['bike', 'road', 'gravel', 'mtb', 'offroad', 'running'] as const;
export type CalqueKey = (typeof CALQUE_KEYS)[number];

export const DEFAULT_CALQUE: CalqueKey = 'bike';

// Deepest zoom the tiles exist at — the "Max zoom" to enter in gpx.studio.
// z14 is where a route gets traced; above it the planner upscales the tile.
export const CALQUE_MAX_ZOOM = 14;

/** XYZ tile template of a calque — NOT tiles.json (gpx.studio would read it as
 * a vector source and show nothing) and NOT the .pmtiles. */
export function calqueTileUrl(calque: CalqueKey = DEFAULT_CALQUE): string {
  return `${CALQUE_BASE}/raster-${calque}/{z}/{x}/{y}.png`;
}
