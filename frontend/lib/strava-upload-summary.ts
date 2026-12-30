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

/** Shape of the `/imports/files` answer the summary helpers read. */
export interface ImportAnswer {
  skipped?: number;
  failed?: number;
  errors?: unknown;
  reasons?: unknown;
}

/** Reason codes that mean "the file was SKIPPED" (not an error). */
const SKIP_CODES = [
  'duplicate', 'out_of_scope', 'unknown_sport', 'no_track', 'planned_route', 'several_activities',
] as const;
/** Reason codes that mean "the file could NOT be imported". */
const FAIL_CODES = ['unreadable', 'too_dense', 'server_error'] as const;

function reasonCodes(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  return reasons
    .map((r) => (r && typeof r === 'object' ? (r as { code?: unknown }).code : null))
    .filter((c): c is string => typeof c === 'string');
}

/** Translated, de-duplicated sentences for the codes of one class. */
function translated(reasons: unknown, wanted: readonly string[], t: Translate): string[] {
  const seen = new Set<string>();
  for (const code of reasonCodes(reasons)) {
    if (wanted.includes(code)) seen.add(t(`strava.reason.${code}`));
  }
  return [...seen];
}

/** The per-file free-text `errors` of an older server (strings only). */
export function importReasons(errors: unknown): string[] {
  return Array.isArray(errors)
    ? errors.filter((e): e is string => typeof e === 'string' && e.trim() !== '')
    : [];
}

/**
 * One line for an uploaded file that was SKIPPED (already imported, sport out
 * of scope, no sport) with the reason in the rider's language — a skip is not
 * an error, but the rider must learn why a ride is not on the map. `null`
 * when nothing was skipped.
 */
export function skippedFileNote(fileName: string, data: ImportAnswer | null, t: Translate): string | null {
  if (!data) return null;
  const why = translated(data.reasons, SKIP_CODES, t);
  return why.length ? `${fileName} — ${why.join(' ; ')}` : null;
}

/**
 * One line for an uploaded file the server could NOT import (unreadable, too
 * dense, server error), translated. Covers the case where the server counts
 * neither `skipped` nor `failed` (a file that does not parse). Falls back to
 * the raw `errors` text of an older server when `failed` says so. `null` when
 * the file was fine.
 */
export function failedFileNote(
  fileName: string, data: ImportAnswer | null, t: Translate, fallback: string,
): string | null {
  if (!data) return null;
  const why = translated(data.reasons, FAIL_CODES, t);
  if (why.length) return `${fileName} — ${why.join(' ; ')}`;
  if ((data.failed ?? 0) <= 0) return null;
  const raw = importReasons(data.errors);
  return `${fileName} — ${raw.length ? raw.join(' ; ') : fallback}`;
}
