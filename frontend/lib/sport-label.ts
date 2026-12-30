/** Sports the heatmap tiles can carry, each with a `sport.<key>` label. */
const LABELLED_SPORTS = new Set(['bike', 'road', 'gravel', 'mtb', 'offroad', 'running']);

/**
 * The rider-facing name of a tile's `sport` value ("road" → "Route").
 * An unknown value is shown as it is, never as a missing translation key.
 */
export function sportLabel(sport: string, t: (key: string) => string): string {
  return LABELLED_SPORTS.has(sport) ? t(`sport.${sport}`) : sport;
}
