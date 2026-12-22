import { describe, it, expect } from 'vitest';
import { buildUploadSummary, failedFileNote, importReasons, skippedFileNote } from '../strava-upload-summary';

// Fake translator: echoes "key(count,s)" so assertions stay readable and the
// test drives the REAL formatter (no inline mirror of its logic).
const t = (key: string, vars?: Record<string, string | number>): string => {
  if (key === 'strava.heatNote') return ' + heat';
  if (!vars) return key;
  return `${key}[${vars.count}${vars.s ?? ''}]`;
};

describe('buildUploadSummary', () => {
  it('joins present buckets with a middot and appends the heat note when something imported', () => {
    expect(buildUploadSummary({ imported: 3, skipped: 1, failed: 0 }, t)).toBe(
      'strava.resultImported[3s] · strava.resultSkipped[1] + heat',
    );
  });

  it('omits zero buckets', () => {
    expect(buildUploadSummary({ imported: 1, skipped: 0, failed: 0 }, t)).toBe(
      'strava.resultImported[1] + heat',
    );
  });

  it('singular vs plural s flag', () => {
    expect(buildUploadSummary({ imported: 2, skipped: 0, failed: 0 }, t)).toContain('[2s]');
    expect(buildUploadSummary({ imported: 1, skipped: 0, failed: 0 }, t)).toContain('[1]');
  });

  it('no heat note when nothing imported (only failures/skips)', () => {
    const out = buildUploadSummary({ imported: 0, skipped: 0, failed: 2 }, t);
    expect(out).toBe('strava.resultFailed[2s]');
    expect(out).not.toContain('heat');
  });

  it('empty result is an empty string', () => {
    expect(buildUploadSummary({ imported: 0, skipped: 0, failed: 0 }, t)).toBe('');
  });
});

// What the real `/imports/files` returns: stable codes in `reasons`.
const tr = (key: string): string => `<${key}>`;

describe('skippedFileNote', () => {
  it('explains a duplicate, the most common skip', () => {
    const data = { skipped: 1, failed: 0, errors: [], reasons: [{ file: 'a.gpx', code: 'duplicate' }] };
    expect(skippedFileNote('a.gpx', data, tr)).toBe('a.gpx — <strava.reason.duplicate>');
  });

  it('translates an out-of-scope skip instead of echoing the server text', () => {
    const data = {
      skipped: 1, errors: ["a.gpx: GPX <trk><type>='yoga' is out-of-scope"],
      reasons: [{ file: 'a.gpx', code: 'out_of_scope' }],
    };
    expect(skippedFileNote('a.gpx', data, tr)).toBe('a.gpx — <strava.reason.out_of_scope>');
  });

  it('is null when nothing was skipped', () => {
    expect(skippedFileNote('a.gpx', { skipped: 0, reasons: [] }, tr)).toBeNull();
    expect(skippedFileNote('a.gpx', { reasons: [{ file: 'a.gpx', code: 'unreadable' }] }, tr)).toBeNull();
    expect(skippedFileNote('a.gpx', null, tr)).toBeNull();
  });

  it('says each reason once for a multi-member upload', () => {
    const data = { skipped: 2, reasons: [{ file: 'x', code: 'duplicate' }, { file: 'y', code: 'duplicate' }] };
    expect(skippedFileNote('a.zip', data, tr)).toBe('a.zip — <strava.reason.duplicate>');
  });
});

describe('failedFileNote', () => {
  it('reports a file the server could not read even though it counts 0 failed', () => {
    const data = {
      imported: 0, skipped: 0, failed: 0,
      errors: ['GPX parse error: invalid or corrupted file'],
      reasons: [{ file: 'bad.gpx', code: 'unreadable' }],
    };
    expect(failedFileNote('bad.gpx', data, tr, 'fallback')).toBe('bad.gpx — <strava.reason.unreadable>');
  });

  it('falls back to the raw text of a server that sends no codes', () => {
    expect(failedFileNote('a.gpx', { failed: 1, errors: ['boom'] }, tr, 'fallback')).toBe('a.gpx — boom');
    expect(failedFileNote('a.gpx', { failed: 1, errors: [] }, tr, 'fallback')).toBe('a.gpx — fallback');
  });

  it('is null for a file that went through', () => {
    expect(failedFileNote('a.gpx', { failed: 0, reasons: [{ file: 'a.gpx', code: 'duplicate' }] }, tr, 'f')).toBeNull();
    expect(failedFileNote('a.gpx', null, tr, 'f')).toBeNull();
  });

  it('keeps only non-empty string errors', () => {
    expect(importReasons(['a', 3, '', null, 'b'])).toEqual(['a', 'b']);
    expect(importReasons('nope')).toEqual([]);
  });
});
