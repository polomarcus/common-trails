// A route opened on /map from its link (`/map?route=<id>`, what `/share/<id>`
// redirects to), and the addresses to take it elsewhere.
import { API_URL } from '@/lib/api-client';
import { getCurrentUserId } from '@/lib/auth';
import { lineParts } from '@/lib/map-utils';

export interface SharedRoute {
  id: string;
  name: string;
  description: string | null;
  sport: string;
  visibility: string;
  distance_m: number | null;
  elevation_gain_m: number | null;
  /** The signed-in rider owns it: decides what is offered, never what is allowed. */
  isMine: boolean;
  /** [lon, lat] or [lon, lat, elevation_m], all parts in order. */
  coords: number[][];
  /** Set only when the trace has gaps (MultiLineString). */
  parts?: number[][][];
}

export type SharedRouteResult =
  | { status: 'ready'; route: SharedRoute }
  | { status: 'missing' }
  | { status: 'error' };

/** `missing` = deleted, unknown or private: the API answers 404 to all three. */
export async function fetchSharedRoute(id: string): Promise<SharedRouteResult> {
  try {
    const resp = await fetch(`${API_URL}/routes/${encodeURIComponent(id)}`, { credentials: 'include' });
    if (resp.status === 404) return { status: 'missing' };
    if (!resp.ok) return { status: 'error' };
    const data = await resp.json();
    let parts: number[][][] = [];
    try { parts = lineParts(JSON.parse(data.geometry_geojson ?? 'null')); } catch { /* shown without a trace */ }
    return {
      status: 'ready',
      route: {
        id: data.id,
        name: data.name ?? '',
        description: data.description ?? null,
        sport: data.sport,
        visibility: data.visibility,
        distance_m: data.distance_m ?? null,
        elevation_gain_m: data.elevation_gain_m ?? null,
        isMine: !!data.owner_id && data.owner_id === getCurrentUserId(),
        coords: parts.flat(),
        parts: parts.length > 1 ? parts : undefined,
      },
    };
  } catch {
    return { status: 'error' };
  }
}

/** `/map` query string with the route set or removed. The position is kept; a ride
 * (`activity`) is not: on reload it would take the place of the route. */
export function withRouteParam(search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  if (id) {
    params.set('route', id);
    params.delete('activity');
  } else params.delete('route');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** The editor of /map, on a new route. */
export const NEW_ROUTE_URL = '/map?tracer=1';

/** The editor on this route — on a copy of it when it belongs to someone else. */
export function routeEditUrl(id: string): string {
  return `/map?tracer=${encodeURIComponent(id)}`;
}

/** Download of the GPX, with the session: also works for the owner of a private route. */
export function routeGpxUrl(id: string): string {
  return `${API_URL}/routes/${encodeURIComponent(id)}/gpx`;
}

/** The link to send: messaging apps show its preview card, people land on the map. */
export function routeShareUrl(id: string, origin: string): string {
  return new URL(`${API_URL}/share/${encodeURIComponent(id)}`, origin).href;
}

/** gpx.studio opens the files listed in `files`: it fetches them from its own page,
 * hence the open (CORS `*`) address, which refuses private routes. */
export function gpxStudioUrl(id: string, origin: string): string {
  return `https://gpx.studio/app?files=${encodeURIComponent(JSON.stringify([`${routeShareUrl(id, origin)}/route.gpx`]))}`;
}
