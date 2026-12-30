// The "calques" — the community heatmap as an overlay for route planners
// (gpx.studio, VisuGPX…). Mirrors the backend SSOT: build_pmtiles.py
// (_CALQUE_SPORTS, calque_prefix, DEFAULT_CALQUE_SPORT) and
// app/api/calque_tiles.py (the style / vector / deep-zoom URLs).

export const CALQUE_BASE = 'https://chemins-communs.fr/tiles';

// `bike` = every cycling sport (road + gravel + MTB + off-road) in one overlay:
// the one a route planner wants by default. The others are one sport each.
export const CALQUE_KEYS = ['bike', 'road', 'gravel', 'mtb', 'offroad', 'running'] as const;
export type CalqueKey = (typeof CALQUE_KEYS)[number];

export const DEFAULT_CALQUE: CalqueKey = 'bike';

/** MapLibre style of a calque — what gpx.studio takes in its "URL(s)" field
 * ("WMTS, WMS or MapLibre style JSON"). Drawn as vector: thin lines, sharp at
 * every zoom, nothing to set but the layer type. */
export function calqueStyleUrl(calque: CalqueKey = DEFAULT_CALQUE): string {
  return `${CALQUE_BASE}/calque/${calque}/style.json`;
}

/** Raster XYZ tile template of a calque — for every tool that only takes
 * `{z}/{x}/{y}.png` tiles (VisuGPX, Leaflet, OsmAnd…). Served at every zoom
 * (pre-rendered up to 14, drawn on request above), so no "max zoom" to set. */
export function calqueTileUrl(calque: CalqueKey = DEFAULT_CALQUE): string {
  return `${CALQUE_BASE}/raster-${calque}/{z}/{x}/{y}.png`;
}

/** One line of VisuGPX's "Cartes supplémentaires" box: `title;url`. */
export function calqueVisuGpxLine(calque: CalqueKey = DEFAULT_CALQUE): string {
  return `Chemins Communs;${calqueTileUrl(calque)}`;
}
