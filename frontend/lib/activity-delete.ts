/**
 * Deleting one of the rider's own traces (DELETE /me/activities/{id}): the row,
 * its raw file, and — at the next rebuild — its line on the community map.
 */
import { ApiError, apiFetch } from '@/lib/api-client';
import {
  USER_TRACE_GLOW_LAYER, USER_TRACE_HIT_LAYER, USER_TRACE_LINE_LAYER,
} from '@/lib/user-traces-layers';

/** Resolves once the trace is gone — also when it already was (another tab). */
export async function deleteActivity(id: string): Promise<void> {
  try {
    await apiFetch(`/me/activities/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
}

/**
 * Take deleted traces off "Ma heatmap" without a reload. A filter, not new
 * data: the per-user PMTiles file still holds them until it is rebuilt.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function hideUserTraces(map: any, ids: string[]): void {
  if (ids.length === 0) return;
  const filter = ['!', ['in', ['get', 'id'], ['literal', ids]]];
  for (const layer of [USER_TRACE_GLOW_LAYER, USER_TRACE_LINE_LAYER, USER_TRACE_HIT_LAYER]) {
    if (map?.getLayer?.(layer)) map.setFilter(layer, filter);
  }
}
