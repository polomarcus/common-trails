/** The four sports of the planner: which go together, what the map shows, what the account keeps. */
import { describe, expect, it } from 'vitest';
import { PILLS, heatmapSportOf, isTicked, rideOf, savedSportOf, tapPill, type Pill, type Ride } from '@/lib/planner/sports';

const BOTH: Ride = { sport: 'offroad', bikes: 'both' };
const ticked = (ride: Ride) => PILLS.filter((pill) => isTicked(ride, pill));
const after = (...taps: Pill[]) => ticked(taps.reduce(tapPill, BOTH));

describe('the sport pills', () => {
  it('gravel and mountain bike go together, road and running alone', () => {
    expect(after()).toEqual(['gravel', 'mtb']);
    expect(after('route')).toEqual(['route']);
    expect(after('route', 'running')).toEqual(['running']);
    expect(after('route', 'gravel')).toEqual(['gravel']); // takes the place of the road
    expect(after('route', 'gravel', 'mtb')).toEqual(['gravel', 'mtb']);
  });

  it('a second tap takes a bike off, but never the last one', () => {
    expect(after('mtb')).toEqual(['gravel']);
    expect(after('gravel')).toEqual(['mtb']);
    expect(after('mtb', 'gravel')).toEqual(['gravel']);
    expect(after('route', 'route')).toEqual(['route']);
  });

  it('the map shows the rides of these sports, and off-road ones that say no more', () => {
    expect(heatmapSportOf(BOTH)).toBe('offroad');
    expect(heatmapSportOf({ sport: 'offroad', bikes: 'gravel' })).toBe('gravel+offroad');
    expect(heatmapSportOf({ sport: 'offroad', bikes: 'mtb' })).toBe('mtb+offroad');
    expect(heatmapSportOf({ sport: 'route', bikes: 'gravel' })).toBe('road');
    expect(heatmapSportOf({ sport: 'running', bikes: 'both' })).toBe('running');
  });

  it('a saved route comes back with the sport it was saved in', () => {
    for (const sport of ['road', 'gravel', 'mtb', 'offroad', 'running']) expect(savedSportOf(rideOf(sport))).toBe(sport);
  });
});
