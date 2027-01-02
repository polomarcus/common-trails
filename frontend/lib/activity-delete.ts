/**
 * Deleting one of the rider's own traces (DELETE /me/activities/{id}): the row,
 * its raw file, and — at the next rebuild — its line on the community map.
 */
import { ApiError, apiFetch } from '@/lib/api-client';

/** Resolves once the trace is gone — also when it already was (another tab). */
export async function deleteActivity(id: string): Promise<void> {
  try {
    await apiFetch(`/me/activities/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
}
