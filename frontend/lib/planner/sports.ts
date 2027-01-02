import type { Bikes, PlannerSport } from '@/lib/planner/types';

// What the rider ticks, and what it means on the map and in the account. Gravel and
// mountain bike share one network of paths: they only differ here, not in the search.

/** The sport of a drawing. `bikes` only counts off-road. */
export interface Ride { sport: PlannerSport; bikes: Bikes }

export const PILLS = ['route', 'gravel', 'mtb', 'running'] as const;
export type Pill = (typeof PILLS)[number];

export const isTicked = ({ sport, bikes }: Ride, pill: Pill): boolean => (
  sport === 'offroad' ? bikes === pill || (bikes === 'both' && (pill === 'gravel' || pill === 'mtb')) : sport === pill);

/** After a tap: gravel and mountain bike go together, the others alone. One always stays ticked. */
export function tapPill(ride: Ride, pill: Pill): Ride {
  if (pill === 'route' || pill === 'running') return { ...ride, sport: pill };
  const other = pill === 'gravel' ? 'mtb' : 'gravel';
  const keepsOther = isTicked(ride, other);
  if (isTicked(ride, pill)) return keepsOther ? { ...ride, bikes: other } : ride;
  return { sport: 'offroad', bikes: keepsOther ? 'both' : pill };
}

/** The traces to show. Most off-road rides say neither gravel nor mountain bike: they go with both. */
export const heatmapSportOf = ({ sport, bikes }: Ride): string => (
  sport === 'route' ? 'road' : sport === 'running' ? 'running' : bikes === 'both' ? 'offroad' : `${bikes}+offroad`);

/** In the account, the words of the API. */
export type SavedSport = 'road' | 'gravel' | 'mtb' | 'offroad' | 'running';

export const savedSportOf = ({ sport, bikes }: Ride): SavedSport => (
  sport === 'route' ? 'road' : sport === 'running' ? 'running' : bikes === 'both' ? 'offroad' : bikes);

export const rideOf = (savedSport: string): Ride => ({
  sport: savedSport === 'road' ? 'route' : savedSport === 'running' ? 'running' : 'offroad',
  bikes: savedSport === 'gravel' || savedSport === 'mtb' ? savedSport : 'both',
});
