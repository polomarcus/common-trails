import { fetchElevation, withStructures, type ElevationResult } from '@/lib/planner/elevation';
import { fetchSurface, type SurfaceResult } from '@/lib/planner/surface';
import type { LngLat } from '@/lib/planner/types';

/** What a line is like to ride. Null = could not be known. */
export interface LineFacts {
  relief: ElevationResult | null;
  surface: SurfaceResult | null;
}

export async function fetchFacts(line: LngLat[], signal?: AbortSignal): Promise<LineFacts> {
  const [relief, surface] = await Promise.all([fetchElevation(line, { signal }), fetchSurface(line, { signal })]);
  return { relief: relief && surface ? withStructures(relief, surface.structures) : relief, surface };
}

/** The facts, or what is missing after `ms`: a file must not wait for a slow service. */
export async function factsWithin(line: LngLat[], ms: number): Promise<LineFacts> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const late = new Promise<LineFacts>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve({ relief: null, surface: null }));
  });
  try { return await Promise.race([fetchFacts(line, controller.signal), late]); } finally { clearTimeout(timer); }
}
