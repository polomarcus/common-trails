/**
 * Pure formatter for the manual GPX/FIT/ZIP upload result summary.
 *
 * Extracted from app/strava/page.tsx so the "X importée(s) · Y ignorée(s) · Z
 * erreur(s)" string assembly is unit-testable without a browser. Manual uploads
 * ALWAYS feed the community heatmap (the compliant, ODbL, consented path), so a
 * successful import appends the reassuring `strava.heatNote` tail.
 */
export interface UploadCounts {
  imported: number;
  skipped: number;
  failed: number;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function buildUploadSummary(c: UploadCounts, t: Translate): string {
  const parts: string[] = [];
  if (c.imported > 0) {
    parts.push(t('strava.resultImported', { count: c.imported, s: c.imported > 1 ? 's' : '' }));
  }
  if (c.skipped > 0) {
    parts.push(t('strava.resultSkipped', { count: c.skipped, s: c.skipped > 1 ? 's' : '' }));
  }
  if (c.failed > 0) {
    parts.push(t('strava.resultFailed', { count: c.failed, s: c.failed > 1 ? 's' : '' }));
  }
  const heatNote = c.imported > 0 ? t('strava.heatNote') : '';
  return parts.join(' · ') + heatNote;
}

/** The per-file reasons `/imports/files` returns in `errors` (strings only). */
export function importReasons(errors: unknown): string[] {
  return Array.isArray(errors)
    ? errors.filter((e): e is string => typeof e === 'string' && e.trim() !== '')
    : [];
}

/**
 * One line per uploaded file that was SKIPPED (duplicate, out-of-scope sport,
 * no sport…) with the reason the server gave — a skip is not an error, but the
 * rider must learn why a ride is not on the map. `null` when nothing was
 * skipped or the server gave no reason.
 */
export function skippedFileNote(
  fileName: string,
  data: { skipped?: number; failed?: number; errors?: unknown } | null,
): string | null {
  if (!data || (data.skipped ?? 0) <= 0 || (data.failed ?? 0) > 0) return null;
  const reasons = importReasons(data.errors);
  return reasons.length ? `${fileName} — ${reasons.join(' ; ')}` : null;
}
