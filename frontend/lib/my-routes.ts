// The signed-in rider's own routes ("Mes itinéraires"). The editor lives on /map
// (`?tracer=1`, `?tracer=<id>`); everything here happens after a route is saved.
import { apiFetch, ApiError } from '@/lib/api-client';

export type Visibility = 'private' | 'unlisted' | 'public';

export interface MyRoute {
  id: string;
  name: string;
  sport: string;
  visibility: Visibility;
  status?: string;
  description?: string | null;
  distance_m?: number | null;
  elevation_gain_m?: number | null;
  surface_pct?: string | null;
  forked_from_id?: string | null;
  created_at?: string | null;
  last_accessed_at?: string | null;
  deleted_at?: string | null;
}

/** How long the API keeps a deleted route (RESTORE_DAYS). */
const TRASH_MS = 30 * 24 * 60 * 60 * 1000;

const routePath = (id: string) => `/routes/${encodeURIComponent(id)}`;

/** All of them (500 is the limit of an account), the recycle bin included. */
export async function fetchMyRoutes(): Promise<MyRoute[]> {
  const routes = await apiFetch<MyRoute[]>('/me/routes?limit=500&include_deleted=true');
  return routes.filter((r) => !r.deleted_at || trashDeadline(r.deleted_at).getTime() > Date.now());
}

export function patchRoute(id: string, patch: { name?: string; visibility?: Visibility }): Promise<MyRoute> {
  return apiFetch<MyRoute>(routePath(id), { method: 'PATCH', body: JSON.stringify(patch) });
}

/** A private copy, trace and editor points included. */
export function duplicateRoute(id: string, name: string): Promise<MyRoute> {
  return apiFetch<MyRoute>(`${routePath(id)}/fork`, { method: 'POST', body: JSON.stringify({ name: name.slice(0, 255) }) });
}

export function deleteRoute(id: string): Promise<void> {
  return apiFetch<void>(routePath(id), { method: 'DELETE' });
}

export function restoreRoute(id: string): Promise<MyRoute> {
  return apiFetch<MyRoute>(`${routePath(id)}/restore`, { method: 'POST' });
}

/** Last day a deleted route can be restored. */
export function trashDeadline(deletedAt: string): Date {
  return new Date(new Date(deletedAt).getTime() + TRASH_MS);
}

/** Why an action failed, in words that say what to do. */
export function failureText(err: unknown, t: (key: string) => string): string {
  if (!(err instanceof ApiError)) return t('meRoutes.failed.network');
  if (err.status === 401) return t('meRoutes.failed.session');
  if (err.status === 404 || err.status === 410) return t('meRoutes.failed.gone');
  if (err.status === 409) return t('meRoutes.failed.full');
  return t('meRoutes.failed.other');
}
