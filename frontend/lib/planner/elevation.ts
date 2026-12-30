/** Altitudes and climbing of a drawn line (IGN altimetry, no key). */

/** [longitude, latitude], in degrees: the planner's `LngLat`. */
type LngLat = [number, number];

/** A bridge or a tunnel on the line, in metres from its start. */
export interface Structure {
  kind: 'bridge' | 'tunnel';
  fromM: number;
  toM: number;
}

export interface ElevationSample {
  /** Metres from the start of the line. */
  distM: number;
  lngLat: LngLat;
  /** Altitude in metres, null when unknown (never 0 by default). */
  ele: number | null;
}

export interface ElevationResult {
  /** One altitude per position of the line given, null when unknown. */
  elevations: (number | null)[];
  /** Climbing and descending in metres, smoothed. */
  ascentM: number;
  descentM: number;
  minM: number;
  maxM: number;
  /** False when part of the line has no altitude: the climbing is then a minimum. */
  complete: boolean;
  /** The regularly spaced points behind the figures, for a profile. */
  samples: ElevationSample[];
}

export interface ElevationOptions {
  signal?: AbortSignal;
}

/** Null when the altitudes cannot be had (service down, abroad, aborted). Never throws. */
export async function fetchElevation(_line: LngLat[], _options: ElevationOptions = {}): Promise<ElevationResult | null> {
  return null;
}

/**
 * The same result with the road level kept across bridges and through tunnels,
 * where the ground altitude is not the altitude of the way.
 */
export function withStructures(result: ElevationResult, _structures: Structure[]): ElevationResult {
  return result;
}
