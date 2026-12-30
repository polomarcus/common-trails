/** What a drawn line runs on, from the OpenStreetMap ways of the vector tiles. */
import type { Structure } from '@/lib/planner/elevation';

/** [longitude, latitude], in degrees: the planner's `LngLat`. */
type LngLat = [number, number];

/**
 * paved: tarmac, concrete, paving stones. unpaved: gravel, earth, sand…
 * trail: a track or a path whose surface nobody recorded.
 * unknown: no way of the map close enough, or its tile is missing.
 */
export type SurfaceKind = 'paved' | 'unpaved' | 'trail' | 'unknown';

/** A stretch of one kind, in metres from the start of the line. */
export interface SurfaceSegment {
  kind: SurfaceKind;
  fromM: number;
  toM: number;
}

export interface SurfaceResult {
  /** Share of the length per kind: whole numbers that add up to 100. */
  pct: Record<SurfaceKind, number>;
  /** Consecutive stretches covering the whole line. */
  segments: SurfaceSegment[];
  /** Bridges and tunnels, for `withStructures`. */
  structures: Structure[];
}

export interface SurfaceOptions {
  signal?: AbortSignal;
}

/** Null when no tile at all could be read (or aborted). Never throws. */
export async function fetchSurface(_line: LngLat[], _options: SurfaceOptions = {}): Promise<SurfaceResult | null> {
  return null;
}
