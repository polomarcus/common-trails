import { fetchElevation, withStructures, type ElevationResult } from '@/lib/planner/elevation';
import { fetchSurface, type SurfaceResult } from '@/lib/planner/surface';
import type { LngLat } from '@/lib/planner/types';

/** What a line is like to ride. Null = could not be known. */
export interface LineFacts {
  relief: ElevationResult | null;
  surface: SurfaceResult | null;
}

export async function fetchFacts(line: LngLat[], signal?: AbortSignal): Promise<LineFacts> {
  return assemble(...await Promise.all([fetchElevation(line, { signal }), fetchSurface(line, { signal })]));
}

const assemble = (relief: LineFacts['relief'], surface: LineFacts['surface']): LineFacts => (
  { relief: relief && surface ? withStructures(relief, surface.structures) : relief, surface });

/** What is known after `reliefMs` and `surfaceMs` at most: a slow service must not hold a file for ever. */
export async function factsWithin(line: LngLat[], reliefMs: number, surfaceMs: number): Promise<LineFacts> {
  const within = async <T>(ms: number, ask: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try { return await ask(controller.signal); } finally { clearTimeout(timer); }
  };
  const [relief, surface] = await Promise.all([
    within(reliefMs, (signal) => fetchElevation(line, { signal })),
    within(surfaceMs, (signal) => fetchSurface(line, { signal })),
  ]);
  return assemble(relief, surface);
}
