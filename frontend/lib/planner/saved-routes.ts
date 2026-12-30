import { API_URL } from '@/lib/api-client';
import { getCurrentUserId } from '@/lib/auth';
import { lineParts } from '@/lib/map-utils';
import { lineMetres, planFromLine, planLine, type Plan } from '@/lib/planner/plan';
import type { LineFacts } from '@/lib/planner/route-facts';
import type { SavedRoute, SessionContent } from '@/lib/planner/session';
import type { LngLat, PlannerSport } from '@/lib/planner/types';

// The drawing as a route of the rider's account.

/** The sport stored for a new route. `gravel`: the API has no "off-road" to choose. */
const SPORT_TO_SAVE: Record<PlannerSport, string> = { route: 'road', offroad: 'gravel', running: 'running' };

export function plannerSportOf(sport: string): PlannerSport {
  return sport === 'road' ? 'route' : sport === 'running' ? 'running' : 'offroad';
}

/** Longest name taken. */
export const MAX_NAME = 200;

const savedRoute = ({ id, name, visibility, sport, revision }: SavedRoute): SavedRoute => ({ id, name, visibility, sport, revision });

export type LoadedRoute =
  | { status: 'ready'; content: SessionContent }
  | { status: 'missing' }
  | { status: 'error' };

/** Opens a route in the editor: the rider's own to change it, anyone else's as a copy. */
export async function loadRouteToEdit(id: string, copyName: (name: string) => string): Promise<LoadedRoute> {
  try {
    const response = await fetch(`${API_URL}/routes/${encodeURIComponent(id)}`, { credentials: 'include' });
    if (response.status === 404) return { status: 'missing' };
    if (!response.ok) return { status: 'error' };
    const data = await response.json();
    const line = lineParts(JSON.parse(data.geometry_geojson ?? 'null')).flat().map(([lon, lat]): LngLat => [lon, lat]);
    if (line.length < 2) return { status: 'missing' };
    const points: LngLat[] = JSON.parse(data.waypoints_json || '[]');
    // The owner is told to the owner only: without an account, both are null.
    const mine = !!data.owner_id && data.owner_id === getCurrentUserId();
    return {
      status: 'ready',
      content: {
        plan: planFromLine(line, points),
        sport: plannerSportOf(data.sport),
        name: mine ? data.name : copyName(data.name).slice(0, MAX_NAME),
        route: mine ? savedRoute(data) : null,
        copiedFrom: mine ? null : data.id,
        dirty: !mine,
      },
    };
  } catch {
    return { status: 'error' };
  }
}

export type SaveResult =
  | { status: 'saved'; route: SavedRoute }
  /** `login`: the session has ended. `full`: a limit of the account. `gone`: deleted elsewhere since.
   *  `changed`: another trace was saved elsewhere since. `foreign`: it belongs to another account. */
  | { status: 'login' | 'full' | 'gone' | 'changed' | 'foreign' | 'error' };

/** Creates the route, or replaces the one being edited. */
export async function saveRoute(content: SessionContent, { relief, surface }: LineFacts): Promise<SaveResult> {
  const { plan, sport, name, route, copiedFrom } = content;
  const body = {
    name,
    // A finer sport chosen before (mountain bike…) stays, unless the family changed.
    sport: route && plannerSportOf(route.sport) === sport ? route.sport : SPORT_TO_SAVE[sport],
    // Not sent for a route that exists, like its description: the server leaves them
    // alone, and sharing stopped in another tab must not start again here.
    ...(route ? { based_on: route.revision } : { visibility: 'private' }),
    status: 'published',
    geometry_geojson: JSON.stringify({ type: 'LineString', coordinates: withAltitudes(planLine(plan), relief?.elevations ?? null) }),
    waypoints_json: JSON.stringify(plan.points.map((p) => p.at.map(round5))),
    distance_m: Math.round(lineMetres(planLine(plan))),
    elevation_gain_m: relief ? Math.round(relief.ascentM) : null,
    surface_pct: surface ? JSON.stringify(surface.pct) : null,
    forked_from_id: copiedFrom,
  };
  try {
    const response = await fetch(`${API_URL}/routes${route ? `/${encodeURIComponent(route.id)}` : ''}`, {
      method: route ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    if (response.status === 401) return { status: 'login' };
    if (response.status === 409) return { status: 'full' };
    if (response.status === 404 && route) return { status: 'gone' };
    if (response.status === 403 && route) return { status: 'foreign' };
    if (response.status === 412) return { status: 'changed' };
    if (!response.ok) return { status: 'error' };
    return { status: 'saved', route: savedRoute(await response.json()) };
  } catch {
    return { status: 'error' };
  }
}

/** About one metre: enough, and a long route stays light. */
const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

/** All the altitudes, or none: some readers take a missing one for sea level. */
export function withAltitudes(line: LngLat[], altitudes: (number | null)[] | null): number[][] {
  const known = altitudes?.length === line.length && altitudes.every((ele) => ele !== null) ? altitudes : null;
  return line.map(([lon, lat], i) => (known
    ? [round5(lon), round5(lat), Math.round(known[i]! * 10) / 10]
    : [round5(lon), round5(lat)]));
}
