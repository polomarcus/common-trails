/** The project's public Instagram account (linked from the home and method footers). */
export const INSTAGRAM_URL = 'https://www.instagram.com/chemins.communs/';

/** Canonical sport → colour mapping used across all pages. */
export const SPORT_COLORS: Record<string, string> = {
  road: '#2563eb',
  gravel: '#d97706',
  mtb: '#7c3aed',
  offroad: '#0891b2',
  running: '#dc2626',
};

/**
 * "Ma heatmap" — the signed-in rider's OWN traces on /map, drawn in ONE colour
 * (not per sport) so they read at a glance against the community heat ramp
 * (light pink → dark burgundy, HEAT_RAMP_STOPS). A blue stays far from that ramp, so
 * "chemins que j'ai roulés" vs "chemins roulés par les autres" stays legible
 * when both layers are superposed. It was a light cyan
 * (#06b6d4) until 2026-11-11: unreadable at regional zoom, lost in the
 * basemap's rivers and coastline (Paul) — hence a saturated blue. Mirrored in
 * backend/app/api/shared_heatmap.py (_COLOR, the shared raster). Sport colours
 * (SPORT_COLORS) remain for lists, cards and the selected-activity highlight.
 */
export const MY_TRACES_COLOR = '#1447e6';

/**
 * An itinerary on /map, being drawn or opened: yellow with a dark edge (Paul, 2027-01-02).
 * It lies over both heatmaps, so it must stay far from the community ramp and from every
 * colour a rider can give to "Ma heatmap" — it had the very blue of the latter until then.
 * Yellow is unreadable on white: in the panels, text and strokes take the edge's colour.
 */
export const ROUTE_COLOR = '#ffd60a';
export const ROUTE_EDGE_COLOR = '#1f2937';

/** Canonical sport → emoji icon mapping. */
export const SPORT_ICONS: Record<string, string> = {
  road: '🚴',
  gravel: '🪨',
  mtb: '⛰️',
  offroad: '🌿',
  running: '🏃',
};

/** Canonical sport → French label mapping. */
export const SPORT_LABELS: Record<string, string> = {
  road: 'Route',
  gravel: 'Gravel',
  mtb: 'VTT',
  offroad: 'Off-road',
  running: 'Course / Trail',
};

/** Combined sport metadata: label + icon + color. */
export const SPORT_META: Record<string, { label: string; icon: string; color: string }> = {
  road:    { label: 'Route',          icon: '🚴', color: '#2563eb' },
  gravel:  { label: 'Gravel',         icon: '🪨', color: '#d97706' },
  mtb:     { label: 'VTT',           icon: '⛰️', color: '#7c3aed' },
  offroad: { label: 'Off-road',       icon: '🌿', color: '#0891b2' },
  running: { label: 'Course / Trail', icon: '🏃', color: '#dc2626' },
};

/** Sport → MapLibre line-dasharray for CVD-accessible differentiation. undefined = solid. */
export const SPORT_DASH: Record<string, number[] | undefined> = {
  road: undefined,
  gravel: [8, 4],
  mtb: [2, 4],
  offroad: [8, 4, 2, 4],
  running: [4, 4],
};

/** All sport keys for iteration. */
export const SPORTS = ['road', 'gravel', 'mtb', 'offroad', 'running'] as const;

/** POI type → icon + French label mapping. */
export const POI_TYPES: Record<string, { icon: string; label: string }> = {
  water:     { icon: '💧', label: 'Eau' },
  food:      { icon: '🍽️', label: 'Ravitaillement' },
  camp:      { icon: '⛺', label: 'Bivouac' },
  shelter:   { icon: '🏠', label: 'Abri' },
  shop:      { icon: '🛒', label: 'Commerce' },
  train:     { icon: '🚂', label: 'Gare' },
  viewpoint: { icon: '👁', label: 'Point de vue' },
  custom:    { icon: '📌', label: 'Autre' },
};
